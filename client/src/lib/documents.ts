/** PDF layouts for purchase orders, GRNs, delivery challans, site GRNs and invoices */
import { amt, downloadPdf, qtyText } from './pdf';
import { fmtDate, fmtDateAt, litres, milkTotals } from './format';

const lineTax = (qty: number, rate: number, gst: number) => (qty * rate * (gst || 0)) / 100;

export function poPdf(d: any) {
  const sub = d.lines.reduce((a: number, l: any) => a + l.qty_ordered * l.rate, 0);
  const tax = d.lines.reduce((a: number, l: any) => a + lineTax(l.qty_ordered, l.rate, l.gst_rate), 0);
  return downloadPdf({
    title: 'PURCHASE ORDER', number: d.po_no, date: fmtDate(d.po_date), status: d.status,
    parties: [
      { label: 'Vendor', lines: [d.vendor_name, d.vendor_address, d.vendor_gstin && `GSTIN: ${d.vendor_gstin}`, d.vendor_phone && `Ph: ${d.vendor_phone}`] },
      { label: 'Deliver to', lines: [d.deliver_to, d.deliver_address] },
    ],
    meta: [['Expected by', fmtDate(d.expected_date)], ['Payment terms', d.payment_terms_text ?? `${d.payment_terms_days} days`], ['Indent', d.indent_no]],
    columns: [{ header: '#' }, { header: 'Item' }, { header: 'Qty', align: 'right' }, { header: 'Rate', align: 'right' }, { header: 'GST', align: 'right' }, { header: 'Amount', align: 'right' }],
    rows: d.lines.map((l: any, i: number) => [i + 1, l.item_name, qtyText(l.qty_ordered, l.uom), amt(l.rate), `${l.gst_rate ?? 0}%`, amt(l.qty_ordered * l.rate)]),
    totals: [['Subtotal', amt(sub)], ['GST', amt(tax)], ['Total', amt(sub + tax)]],
    notes: d.notes, signatures: ['Prepared by', 'Approved by'], filename: `${d.po_no}.pdf`,
  });
}

export function grnPdf(g: any) {
  const total = g.lines.reduce((a: number, l: any) => a + l.qty_received * l.rate, 0);
  return downloadPdf({
    title: 'GOODS RECEIPT NOTE', number: g.grn_no, date: fmtDateAt(g.grn_date, g.grn_time),
    parties: [
      { label: 'Vendor', lines: [g.vendor_name, g.vendor_address, g.vendor_gstin && `GSTIN: ${g.vendor_gstin}`] },
      { label: 'Received at', lines: [g.deliver_to, g.deliver_address] },
    ],
    meta: [['Purchase order', g.po_no], ['Vendor invoice', g.vendor_invoice_no], ['Received by', g.created_by_name]],
    columns: [{ header: '#' }, { header: 'Item' }, { header: 'Accepted', align: 'right' }, { header: 'Rejected', align: 'right' }, { header: 'Rate', align: 'right' },
      { header: 'Amount', align: 'right' }, { header: 'Batch' }, { header: 'Expiry' }],
    rows: g.lines.map((l: any, i: number) => [i + 1, l.item_name, qtyText(l.qty_received, l.uom), qtyText(l.qty_rejected, l.uom), amt(l.rate),
      amt(l.qty_received * l.rate), l.batch_no ?? '', l.expiry_date ? fmtDate(l.expiry_date) : '']),
    totals: [['Accepted value', amt(total)]],
    notes: g.notes, signatures: ['Received by', 'Checked by'], filename: `${g.grn_no}.pdf`,
  });
}

export function dcPdf(d: any) {
  const received = d.lines.some((l: any) => l.qty_received !== null);
  return downloadPdf({
    title: 'DELIVERY CHALLAN', number: d.dispatch_no, date: fmtDate(d.dispatch_date), status: d.status,
    parties: [
      { label: 'From warehouse', lines: [d.warehouse_name, d.warehouse_address] },
      { label: 'Deliver to', lines: [d.site_name, d.site_address, d.site_city, d.client_name, d.client_gstin && `GSTIN: ${d.client_gstin}`] },
    ],
    meta: [['Indent', d.indent_no], ['Vehicle', d.vehicle_no], ['Driver', d.driver_name], ['Raised by', d.created_by_name], ['Approved by', d.approved_by_name],
      ['Received', d.received_date ? `${fmtDateAt(d.received_date, d.received_time)} by ${d.received_by_name ?? ''}` : null]],
    columns: [{ header: '#' }, { header: 'Item' }, { header: 'Qty sent', align: 'right' }, ...(received ? [{ header: 'Qty received', align: 'right' as const }] : [])],
    rows: d.lines.map((l: any, i: number) => [i + 1, l.item_name, qtyText(l.qty_dispatched, l.uom), ...(received ? [l.qty_received === null ? '' : qtyText(l.qty_received, l.uom)] : [])]),
    notes: d.notes, signatures: ['Dispatched by', 'Approved by (SCM)', 'Received by (site)'], filename: `${d.dispatch_no}.pdf`,
  });
}

export function siteGrnPdf(r: any) {
  // site staff get the document without rates; the server leaves them out
  const priced = r.lines.every((l: any) => l.rate !== undefined);
  const total = r.lines.reduce((a: number, l: any) => a + l.qty * l.rate, 0);
  return downloadPdf({
    title: 'SITE GOODS RECEIPT', number: r.receipt_no, date: fmtDateAt(r.receipt_date, r.receipt_time),
    parties: [
      { label: 'Vendor', lines: [r.vendor_name, r.vendor_address, r.vendor_gstin && `GSTIN: ${r.vendor_gstin}`] },
      { label: 'Received at', lines: [r.site_name, r.site_address, r.site_city, r.client_name] },
    ],
    meta: [['Indent', r.indent_no], ['Vendor bill', r.bill_no], ['Received by', r.created_by_name]],
    columns: [{ header: '#' }, { header: 'Item' }, { header: 'Qty', align: 'right' }, ...(priced ? [{ header: 'Rate', align: 'right' as const }, { header: 'Amount', align: 'right' as const }] : [])],
    rows: r.lines.map((l: any, i: number) => [i + 1, l.item_name, qtyText(l.qty, l.uom), ...(priced ? [amt(l.rate), amt(l.qty * l.rate)] : [])]),
    totals: priced ? [['Total', amt(total)]] : undefined,
    notes: r.notes, signatures: ['Received by', 'Supervisor'], filename: `${r.receipt_no}.pdf`,
  });
}

/** Site code and name, with the customer only where the site's name does not already say it */
function siteText(r: any) {
  const plain = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return [r.site_code, r.site_name, !plain(r.site_name).includes(plain(r.client_name)) && r.client_name].filter(Boolean).join(' - ');
}

export interface VendorMilk { name: string; ids: number[]; rows: any[] }

/** Milk indents split by the vendor who supplies them, one list to send to each. An indent with no vendor yet goes by the
 *  vendors mapped to its site, product by product; where more than one could supply a product it is listed under "A or B". */
export function milkByVendor(list: any[], vendors: { id: number; item_ids: number[] }[]): VendorMilk[] {
  const items = new Map(vendors.map((v) => [v.id, v.item_ids]));
  const groups = new Map<string, VendorMilk>();
  for (const r of list) {
    const parts = new Map<string, { who: any[]; lines: any[] }>();
    for (const l of r.lines ?? []) {
      let who: any[] = r.vendor_id ? [{ id: r.vendor_id, name: r.vendor_name, address: r.vendor_address, phone: r.vendor_phone }]
        : (r.site_vendors ?? []).filter((v: any) => !items.get(v.id)?.length || items.get(v.id)!.includes(l.item_id));
      if (who.length !== 1 && r.vendor_name) who = [{ name: r.vendor_name }]; // already delivered
      const name = who.map((v) => v.name).join(' or ');
      if (!parts.has(name)) parts.set(name, { who, lines: [] });
      parts.get(name)!.lines.push(l);
    }
    for (const [name, { who, lines }] of parts) {
      if (!groups.has(name)) groups.set(name, { name, ids: who.map((v) => v.id).filter(Boolean), rows: [] });
      const one = who.length === 1 ? who[0] : null;
      groups.get(name)!.rows.push({ ...r, vendor_name: name || null, vendor_address: one?.address, vendor_phone: one?.phone, site_vendors: [], lines, total_qty: lines.reduce((a, l) => a + Number(l.qty), 0) });
    }
  }
  return [...groups.values()].sort((a, b) => Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name));
}

/** Milk indents as one compact list: a row per site, with the litres of each milk added up at the end.
 *  Once a GRN is in, what was ordered is shown beside what was received. */
export function milkListPdf(list: any[], file?: string) {
  // the vendor on the indent, else the one who delivered, else whoever is mapped to the site
  const withVendor = list.map((r) => {
    if (r.vendor_name) return r;
    const delivered = [...new Set((r.site_receipts ?? []).map((x: any) => x.vendor_name))].join(', ');
    const mapped: any[] = delivered ? [] : r.site_vendors ?? [];
    const only = mapped.length === 1 ? mapped[0] : null;
    return { ...r, vendor_name: delivered || mapped.map((v) => v.name).join(' / ') || null, vendor_address: only?.address, vendor_phone: only?.phone };
  });
  const rows = withVendor.sort((a, b) => String(a.required_date).localeCompare(b.required_date) || String(a.vendor_name ?? '').localeCompare(b.vendor_name ?? '') || String(a.site_code).localeCompare(b.site_code));
  const uniq = (f: (r: any) => any) => [...new Set(rows.map(f).filter(Boolean))] as string[];
  const days = uniq((r) => r.required_date);
  // one vendor for everything goes at the top; otherwise the sites are listed under their vendors
  const oneVendor = rows[0].vendor_name && rows.every((r) => r.vendor_name === rows[0].vendor_name) ? rows[0] : null;
  const litresOf = (rs: any[]) => litres(rs.reduce((a, r) => a + Number(r.total_qty ?? 0), 0));
  const gotAny = (r: any) => (r.lines ?? []).some((l: any) => Number(l.qty_fulfilled) > 0);
  const received = rows.some(gotAny);
  const gotOf = (rs: any[]) => litres(milkTotals(rs, 'qty_fulfilled').reduce((a, [, v]) => a + v, 0));
  // one line per milk, so each quantity sits beside its own milk
  const linesFor = (rs: any[]) => rs.map((r, i) => {
    const ls = (r.lines ?? []).filter((l: any) => Number(l.qty) > 0 || Number(l.qty_fulfilled) > 0);
    return [i + 1, ...(days.length > 1 ? [fmtDate(r.required_date)] : []), r.indent_no, siteText(r) + (r.supervisor_name ? `\nSupervisor: ${r.supervisor_name}` : '') + (r.notes ? `\nNote: ${r.notes}` : '') + (r.status === 'PENDING' ? '\nNot approved yet' : ''),
      ls.length ? ls.map((l: any) => String(l.item_name)) : ['None'], ls.length ? ls.map((l: any) => litres(l.qty)) : ['0 L'],
      // a dash until the GRN is in
      received ? (gotAny(r) ? ls.map((l: any) => litres(l.qty_fulfilled)) : ['-']) : litres(r.total_qty)];
  });
  const dayText = days.length === 1 ? fmtDate(days[0]) : `${fmtDate(days[0])} to ${fmtDate(days[days.length - 1])}`;
  const got = new Map(milkTotals(rows, 'qty_fulfilled'));
  const no = rows.length === 1 ? rows[0].indent_no : `MILK-LIST-${days[0]}`;
  return downloadPdf({
    title: rows.length === 1 ? 'MILK INDENT' : 'MILK INDENT LIST', number: no, date: fmtDate(new Date().toLocaleDateString('en-CA')),
    parties: [
      ...(oneVendor ? [{ label: 'Vendor', lines: [oneVendor.vendor_name, oneVendor.vendor_address, oneVendor.vendor_phone && `Ph: ${oneVendor.vendor_phone}`] }] : []),
      { label: 'Needed on', lines: [dayText] },
      ...(rows.length > 1 ? [{ label: 'Sites', lines: [`${uniq((r) => r.site_id).length} (${rows.length} indents)`] }] : []),
    ],
    meta: [['Applied by', uniq((r) => r.created_by_name).join(', ')]],
    columns: [{ header: '#', width: 7 }, ...(days.length > 1 ? [{ header: 'Needed on', width: 17 }] : []), { header: 'Indent', width: 25 }, { header: 'Site' },
      { header: 'Milk', width: 54 }, { header: received ? 'Ordered' : 'Quantity', align: 'right' as const, width: 21, litres: true }, { header: received ? 'Received' : 'Total', align: 'right' as const, width: 21, litres: true }],
    rows: oneVendor ? linesFor(rows) : [],
    sections: oneVendor ? undefined : [...new Set(rows.map((r) => r.vendor_name ?? ''))].sort((x, y) => Number(!x) - Number(!y) || x.localeCompare(y)).map((v) => {
      const rs = rows.filter((r) => (r.vendor_name ?? '') === v);
      const sites = new Set(rs.map((r) => r.site_id)).size;
      return { title: v ? `Vendor: ${v}` : 'Vendor: not mapped', note: `${sites} ${sites === 1 ? 'site' : 'sites'}, ${received ? `ordered ${litresOf(rs)}, received ${gotOf(rs)}` : litresOf(rs)}`, rows: linesFor(rs) };
    }),
    // a single indent already shows each milk once
    totals: [...milkTotals(rows).filter(([name, v]) => rows.length > 1 && (v > 0 || got.get(name)! > 0)).map(([name, v]) => [name, litres(v), ...(received ? [litres(got.get(name))] : [])]),
      ['Total milk', litresOf(rows), ...(received ? [gotOf(rows)] : [])]],
    totalsTitle: 'Total by milk', signatures: ['Prepared by', 'Approved by (Ops Head)', 'Received by (vendor)'], compact: true, filename: `${file?.replace(/[^\w-]+/g, '-') ?? no}.pdf`,
  });
}

/** `rate` is one rate, or "55.00 – 56.00" when the rows had different ones */
export interface ReportColumn { key: string; label: string; kind: 'text' | 'date' | 'litres' | 'money' | 'rate' | 'pct' | 'number'; sum?: boolean }

/** A report as it is on screen: the same grouping, filters and totals */
export function reportPdf(r: { title: string; key: string; from?: string; to?: string; filters: [string, string][]; columns: ReportColumn[]; rows: any[] }) {
  const nums = r.columns.filter((c) => c.kind !== 'text' && c.kind !== 'date');
  const landscape = r.columns.length > 7;
  const numWidth = Math.min(19, Math.max(15, ((landscape ? 281 : 194) * 0.62) / Math.max(1, nums.length)));
  // every figure in a column has the same number of decimals, so they line up
  const decimals = (c: ReportColumn) => (c.kind === 'money' || c.kind === 'rate' ? 2 : c.kind === 'pct' ? 1
    : Math.max(0, ...r.rows.map((x) => (String(Math.round(Number(x[c.key] ?? 0) * 1000) / 1000).split('.')[1] ?? '').length)));
  const format = new Map(nums.map((c) => { const n = decimals(c); return [c.key, new Intl.NumberFormat('en-IN', { minimumFractionDigits: n, maximumFractionDigits: n })]; }));
  const cell = (c: ReportColumn, v: any) => (v === null || v === undefined || v === '' ? '-' : c.kind === 'date' ? fmtDate(v) : c.kind === 'text' ? String(v) : c.kind === 'rate' ? String(v).split(' – ').map((x) => format.get(c.key)!.format(Number(x))).join(' - ') : format.get(c.key)!.format(Number(v)) + (c.kind === 'pct' ? '%' : ''));
  const period = r.from && r.to ? `${fmtDate(r.from)} to ${fmtDate(r.to)}` : `As of ${fmtDate(new Date().toLocaleDateString('en-CA'))}`;
  return downloadPdf({
    title: r.title.replace(/^Milk: /, 'Milk ').toUpperCase(), number: `${r.rows.length} ${r.rows.length === 1 ? 'row' : 'rows'}`, date: period, parties: [],
    meta: [['Period', period], ...r.filters], compact: true, landscape,
    columns: r.columns.map((c) => ({ header: c.kind === 'money' || c.kind === 'rate' ? `${c.label} (Rs.)` : c.label, ...(format.has(c.key) ? { align: 'right' as const, width: numWidth } : c.kind === 'date' && r.columns.some((x) => x.kind === 'text') ? { width: 17 } : {}) })),
    rows: r.rows.map((x) => r.columns.map((c) => cell(c, x[c.key]))),
    foot: r.rows.length > 1 ? r.columns.map((c, i) => (c.sum ? cell(c, r.rows.reduce((a, x) => a + Number(x[c.key] ?? 0), 0)) : i === 0 ? 'Total' : '')) : undefined,
    filename: `report-${r.key}${r.from ? `-${r.from}-to-${r.to}` : ''}.pdf`,
  });
}

export function invoicePdf(inv: any) {
  return downloadPdf({
    title: 'TAX INVOICE', number: inv.invoice_no, date: fmtDate(inv.invoice_date), status: inv.status,
    parties: [
      { label: 'Bill to', lines: [inv.client_name, inv.billing_address, inv.gstin && `GSTIN: ${inv.gstin}`] },
      { label: 'Ship to', lines: [inv.site_name, inv.site_address] },
    ],
    meta: [['Due date', fmtDate(inv.due_date)], ['Payment term', inv.payment_term_name], ['Delivery challan', inv.dispatch_no]],
    columns: [{ header: '#' }, { header: 'Item / description' }, { header: 'HSN' }, { header: 'Qty', align: 'right' }, { header: 'Rate', align: 'right' }, { header: 'Amount', align: 'right' }],
    rows: inv.lines.map((l: any, i: number) => [i + 1, l.item_name, l.hsn_code ?? '', qtyText(l.qty, l.uom), amt(l.rate), amt(l.amount)]),
    totals: [['Subtotal', amt(inv.amount)], ['GST', amt(inv.tax_amount)], ['Total', amt(Number(inv.amount) + Number(inv.tax_amount))],
      ['Received', amt(inv.received)], ['Balance due', amt(inv.balance)]],
    notes: inv.notes, signatures: ['Authorised signatory'], filename: `${inv.invoice_no}.pdf`,
  });
}
