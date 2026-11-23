/** PDF layouts for purchase orders, GRNs, delivery challans, site GRNs and invoices */
import { amt, downloadPdf, qtyText } from './pdf';
import { fmtDate } from './format';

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
    title: 'GOODS RECEIPT NOTE', number: g.grn_no, date: fmtDate(g.grn_date),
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
      ['Received', d.received_date ? `${fmtDate(d.received_date)} by ${d.received_by_name ?? ''}` : null]],
    columns: [{ header: '#' }, { header: 'Item' }, { header: 'Qty sent', align: 'right' }, ...(received ? [{ header: 'Qty received', align: 'right' as const }] : [])],
    rows: d.lines.map((l: any, i: number) => [i + 1, l.item_name, qtyText(l.qty_dispatched, l.uom), ...(received ? [l.qty_received === null ? '' : qtyText(l.qty_received, l.uom)] : [])]),
    notes: d.notes, signatures: ['Dispatched by', 'Approved by (SCM)', 'Received by (site)'], filename: `${d.dispatch_no}.pdf`,
  });
}

export function siteGrnPdf(r: any) {
  const total = r.lines.reduce((a: number, l: any) => a + l.qty * l.rate, 0);
  return downloadPdf({
    title: 'SITE GOODS RECEIPT', number: r.receipt_no, date: fmtDate(r.receipt_date),
    parties: [
      { label: 'Vendor', lines: [r.vendor_name, r.vendor_address, r.vendor_gstin && `GSTIN: ${r.vendor_gstin}`] },
      { label: 'Received at', lines: [r.site_name, r.site_address, r.site_city, r.client_name] },
    ],
    meta: [['Indent', r.indent_no], ['Vendor bill', r.bill_no], ['Received by', r.created_by_name]],
    columns: [{ header: '#' }, { header: 'Item' }, { header: 'Qty', align: 'right' }, { header: 'Rate', align: 'right' }, { header: 'Amount', align: 'right' }],
    rows: r.lines.map((l: any, i: number) => [i + 1, l.item_name, qtyText(l.qty, l.uom), amt(l.rate), amt(l.qty * l.rate)]),
    totals: [['Total', amt(total)]],
    notes: r.notes, signatures: ['Received by', 'Supervisor'], filename: `${r.receipt_no}.pdf`,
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
