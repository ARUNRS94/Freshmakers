import type { PoolClient } from 'pg';
import { one, q } from './db.js';
import { addDays, bad, notFound } from './http.js';
import { assertWholeLitres, postLedger, refreshIndent } from './stock.js';

export interface ReceiptChange {
  receipt_date?: string;
  /** HH:MM, or null to clear it */
  receipt_time?: string | null;
  bill_no?: string | null;
  notes?: string | null;
  /** Lines left out keep their quantity and rate; a quantity of 0 takes the line off */
  lines?: { id: number; qty?: number; rate?: number }[];
}

const money = (n: number) => Math.round(n * 100) / 100;

/** Changes a site GRN after it was saved, and keeps everything made from it in step: the site's stock, the vendor bill
 *  (amount, GST, dates), a payment made at purchase, and how much of the indent is fulfilled. */
export async function rewriteSiteReceipt(c: PoolClient, id: number, ch: ReceiptChange) {
  const sr = await one<any>(
    `SELECT r.*, to_char(r.receipt_date,'YYYY-MM-DD') rday, i.vendor_id indent_vendor, i.status indent_status,
            EXISTS (SELECT 1 FROM vendors lv WHERE lv.id=r.vendor_id AND lv.vendor_type='LOCAL_MARKET') local
     FROM site_receipts r JOIN indents i ON i.id=r.indent_id WHERE r.id=$1 FOR UPDATE OF r`, [id], c);
  if (!sr) throw notFound('Site GRN');
  const day = ch.receipt_date ?? sr.rday;
  const old = await q<any>(`SELECT l.*, it.name, it.uom, it.gst_rate FROM site_receipt_lines l JOIN items it ON it.id=l.item_id WHERE l.receipt_id=$1 ORDER BY l.id`, [id], c);
  const given = new Map((ch.lines ?? []).map((l) => [Number(l.id), l]));
  for (const lid of given.keys()) if (!old.some((l) => l.id === lid)) throw bad('That line is not on this GRN');
  const next = old.map((l) => {
    const g = given.get(l.id);
    const qty = g?.qty === undefined ? Number(l.qty) : Number(g.qty);
    const rate = g?.rate === undefined ? Number(l.rate) : Number(g.rate);
    if (!(qty >= 0)) throw bad(`${l.name}: the quantity cannot be negative`);
    if (!(rate >= 0)) throw bad(`${l.name}: the rate cannot be negative`);
    return { ...l, qty, rate };
  });
  const kept = next.filter((l) => l.qty > 0);
  if (!kept.length) throw bad('A GRN needs at least one item with a quantity received');
  await assertWholeLitres(c, kept);

  // no more than 10% over what the indent line still needed, counting other GRNs
  for (const l of kept) {
    if (!l.indent_line_id) continue;
    const il = await one<{ need: number; other: number }>(
      `SELECT COALESCE(il.qty_approved, il.qty_requested) need,
              COALESCE((SELECT SUM(x.qty) FROM site_receipt_lines x WHERE x.indent_line_id=il.id AND x.receipt_id<>$2),0) other
       FROM indent_lines il WHERE il.id=$1`, [l.indent_line_id, id], c);
    if (il && l.qty + Number(il.other) > Number(il.need) * 1.1 + 1e-9)
      throw bad(`${l.name}: ${l.qty} is more than the indent allows (${Number(il.need)} ordered, ${Number(il.other)} received on other GRNs)`);
  }

  // lines
  for (const l of next) {
    if (l.qty > 0) await c.query('UPDATE site_receipt_lines SET qty=$2, rate=$3 WHERE id=$1', [l.id, l.qty, l.rate]);
    else await c.query('DELETE FROM site_receipt_lines WHERE id=$1', [l.id]);
  }
  const head = {
    receipt_time: ch.receipt_time === undefined ? sr.receipt_time : ch.receipt_time,
    bill_no: ch.bill_no === undefined ? sr.bill_no : ch.bill_no,
    notes: ch.notes === undefined ? sr.notes : ch.notes,
  };
  await c.query('UPDATE site_receipts SET receipt_date=$2, receipt_time=$3, bill_no=$4, notes=$5 WHERE id=$1', [id, day, head.receipt_time, head.bill_no, head.notes]);

  // stock: the GRN's ledger rows are posted again from its lines
  await c.query(`DELETE FROM stock_ledger WHERE ref_type='SITE_GRN' AND ref_id=$1`, [id]);
  await postLedger(c, kept.map((l) => ({ site_id: sr.site_id, txn_date: day, item_id: l.item_id, qty: l.qty, rate: l.rate, txn_type: 'GRN', ref_type: 'SITE_GRN', ref_id: id, created_by: sr.created_by })));

  // the vendor bill made from it
  const bill = await one<any>(`SELECT b.*, to_char(b.bill_date,'YYYY-MM-DD') bday, to_char(b.due_date,'YYYY-MM-DD') dday FROM vendor_bills b WHERE b.site_receipt_id=$1 FOR UPDATE`, [id], c);
  if (bill) {
    const amounts = kept.map((l) => ({ ...l, amount: money(l.qty * l.rate) }));
    const total = money(amounts.reduce((a, l) => a + l.amount, 0));
    const tax = sr.local ? 0 : money(amounts.reduce((a, l) => a + (l.amount * Number(l.gst_rate ?? 0)) / 100, 0));
    const atPurchase = await one<{ id: number; amount: number }>(
      `SELECT id, amount FROM vendor_payments WHERE bill_id=$1 AND notes='Paid at purchase' ORDER BY id LIMIT 1`, [bill.id], c);
    const others = await one<{ paid: number }>(`SELECT COALESCE(SUM(amount),0) paid FROM vendor_payments WHERE bill_id=$1 AND id<>$2`, [bill.id, atPurchase?.id ?? 0], c);
    if (Number(others!.paid) > total + tax + 0.009)
      throw bad(`Payments of ₹${Number(others!.paid).toFixed(2)} are already recorded on bill ${bill.bill_no}, more than its new total of ₹${(total + tax).toFixed(2)}. Correct the payment first.`);
    const shift = (d: string) => addDays(d, Math.round((Date.parse(day) - Date.parse(bill.bday)) / 86_400_000));
    await c.query('UPDATE vendor_bills SET amount=$2, tax_amount=$3, bill_date=$4, due_date=$5, bill_no=$6 WHERE id=$1',
      [bill.id, total, tax, day, shift(bill.dday), bill.bill_no === (sr.bill_no || sr.receipt_no) ? head.bill_no || sr.receipt_no : bill.bill_no]);
    await c.query('DELETE FROM vendor_bill_lines WHERE bill_id=$1', [bill.id]);
    for (const l of amounts)
      await c.query('INSERT INTO vendor_bill_lines(bill_id,item_id,qty,rate,amount) VALUES ($1,$2,$3,$4,$5)', [bill.id, l.item_id, l.qty, l.rate, l.amount]);
    if (atPurchase && total > 0) await c.query('UPDATE vendor_payments SET amount=$2, pay_date=$3 WHERE id=$1', [atPurchase.id, total, day]);
    else if (atPurchase) await c.query('DELETE FROM vendor_payments WHERE id=$1', [atPurchase.id]);
  }
  await refreshIndent(c, sr.indent_id);
  return { id, receipt_no: sr.receipt_no as string, before: old.map((l) => ({ item: l.name, qty: Number(l.qty), rate: Number(l.rate) })),
    after: kept.map((l) => ({ item: l.name, qty: l.qty, rate: l.rate })) };
}
