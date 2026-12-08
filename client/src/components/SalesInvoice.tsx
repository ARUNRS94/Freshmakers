import { useState } from 'react';
import { api } from '../lib/api';
import { useApi, useLookups } from '../lib/hooks';
import { fmtDate, money, siteLabel, today } from '../lib/format';
import { invoicePdf } from '../lib/documents';
import { Badge, ErrorBox, Icon, Spinner, Stat, useToast } from './ui';
import { Field, Input, Modal, Select } from './Form';
import { SearchSelect } from './SearchSelect';

type InvLine = { item_id: string; description: string; qty: string; rate: string; gst: string };
const blankLine = (): InvLine => ({ item_id: '', description: '', qty: '1', rate: '', gst: '' });

/** A manual invoice: items and/or free-text lines such as a service or monthly charge */
export function NewInvoiceModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const lk = useLookups();
  const toast = useToast();
  const [clientId, setClientId] = useState('');
  const [siteId, setSiteId] = useState('');
  const [date, setDate] = useState(today());
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<InvLine[]>([blankLine()]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const items = lk?.items ?? [];
  const upd = (i: number, p: Partial<InvLine>) => setLines(lines.map((l, k) => (k === i ? { ...l, ...p } : l)));
  const rows = lines.map((l) => {
    const amount = Number(l.qty || 0) * Number(l.rate || 0);
    const gst = l.gst !== '' ? Number(l.gst) : Number(items.find((i) => String(i.id) === l.item_id)?.gst_rate ?? 0);
    return { amount, tax: (amount * gst) / 100 };
  });
  const sub = rows.reduce((a, r) => a + r.amount, 0);
  const tax = rows.reduce((a, r) => a + r.tax, 0);

  const save = async () => {
    setErr('');
    if (!clientId) return setErr('Choose the customer');
    const ls = lines.filter((l) => (l.item_id || l.description.trim()) && Number(l.qty) > 0);
    if (!ls.length) return setErr('Add at least one line with an item or description and a quantity');
    setBusy(true);
    try {
      const r = await api<{ id: number; invoice_no: string }>('/finance/client-invoices', { body: { client_id: Number(clientId), site_id: siteId ? Number(siteId) : undefined,
        invoice_date: date, notes, lines: ls.map((l) => ({ item_id: l.item_id ? Number(l.item_id) : undefined, description: l.description, qty: Number(l.qty), rate: Number(l.rate || 0),
          gst_rate: l.gst === '' ? undefined : Number(l.gst) })) } });
      toast(`Invoice ${r.invoice_no} created`);
      onCreated(r.id);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title="New invoice" wide
      footer={<><span className="grow small"><strong>Total {money(sub + tax, true)}</strong> <span className="muted">incl. GST {money(tax, true)}</span></span>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Create invoice'}</button></>}>
      <ErrorBox>{err}</ErrorBox>
      <div className="form-grid">
        <Field label="Customer" required>
          <SearchSelect value={clientId} required label="Customer" options={(lk?.clients ?? []).map((c) => ({ value: c.id, label: `${c.name} (${c.code})` }))} onChange={(v) => { setClientId(v); setSiteId(''); }} />
        </Field>
        <Field label="Site" hint="Optional">
          <Select value={siteId} placeholder="—" onChange={(e) => setSiteId(e.target.value)} options={(lk?.sites ?? []).filter((s) => String(s.client_id) === clientId).map((s) => ({ value: s.id, label: siteLabel(s) }))} />
        </Field>
        <Field label="Invoice date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
      <div className="dt-scroll">
        <table className="table">
          <thead><tr><th>Item</th><th>Or description</th><th>Qty</th><th>Rate (₹)</th><th>GST %</th><th className="ta-right">Amount</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td data-label="Item" style={{ minWidth: 200 }}>
                  <SearchSelect value={l.item_id} label="Item" options={items.map((x) => ({ value: x.id, label: `${x.name} (${x.uom})` }))}
                    onChange={(v) => { const it = items.find((x) => String(x.id) === v); upd(i, { item_id: v, rate: l.rate || String(it?.std_sale_rate ?? '') }); }} />
                </td>
                <td data-label="Description"><input className="input" value={l.description} placeholder="e.g. Machine service" onChange={(e) => upd(i, { description: e.target.value })} /></td>
                <td data-label="Qty"><input className="input" type="number" min="0" step="any" value={l.qty} onChange={(e) => upd(i, { qty: e.target.value })} /></td>
                <td data-label="Rate"><input className="input" type="number" min="0" step="any" value={l.rate} onChange={(e) => upd(i, { rate: e.target.value })} /></td>
                <td data-label="GST %"><input className="input" type="number" min="0" max="100" step="any" value={l.gst} placeholder="item" onChange={(e) => upd(i, { gst: e.target.value })} /></td>
                <td className="ta-right" data-label="Amount">{money(rows[i].amount, true)}</td>
                <td><button type="button" className="icon-btn danger" aria-label="Remove line" onClick={() => setLines(lines.length > 1 ? lines.filter((_, k) => k !== i) : [blankLine()])}><Icon name="x" size={16} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row gap">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLines([...lines, blankLine()])}><Icon name="plus" size={15} /> Add line</button>
      </div>
      <Field label="Notes"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
    </Modal>
  );
}

/** One invoice with its lines and payments, and a PDF download */
export function InvoiceModal({ id, onClose }: { id: number; onClose: () => void }) {
  const { data: inv, error } = useApi<any>(`/finance/client-invoices/${id}`);
  const [busy, setBusy] = useState(false);
  const pdf = async () => {
    setBusy(true);
    try {
      await invoicePdf(inv);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} wide title={inv ? <>{inv.invoice_no} <Badge>{inv.status}</Badge></> : 'Invoice'}
      footer={<><button className="btn btn-ghost" onClick={onClose}>Close</button><button className="btn" disabled={!inv || busy} onClick={pdf}><Icon name="download" size={15} /> Download PDF</button></>}>
      <ErrorBox>{error}</ErrorBox>
      {!inv ? <Spinner /> : (
        <>
          <div className="stats">
            <Stat label="Customer">{inv.client_name}</Stat>
            <Stat label="Site">{inv.site_name ?? '—'}</Stat>
            <Stat label="Invoice date">{fmtDate(inv.invoice_date)}</Stat>
            <Stat label="Due">{fmtDate(inv.due_date)}{inv.payment_term_name ? ` · ${inv.payment_term_name}` : ''}</Stat>
            <Stat label="Total">{money(Number(inv.amount) + Number(inv.tax_amount), true)}</Stat>
            <Stat label="Balance">{money(inv.balance, true)}</Stat>
          </div>
          <div className="dt-scroll">
            <table className="table">
              <thead><tr><th>Item / description</th><th className="ta-right">Qty</th><th className="ta-right">Rate</th><th className="ta-right">Amount</th></tr></thead>
              <tbody>
                {inv.lines.map((l: any) => (
                  <tr key={l.id}><td className="td-primary" data-label="Item">{l.item_name}</td><td className="ta-right" data-label="Qty">{l.qty} {l.uom ?? ''}</td>
                    <td className="ta-right" data-label="Rate">{money(l.rate, true)}</td><td className="ta-right" data-label="Amount">{money(l.amount, true)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {inv.receipts.length > 0 && (
            <p className="muted small">Payments: {inv.receipts.map((r: any) => `${fmtDate(r.receipt_date)} ${money(r.amount, true)} (${r.mode})`).join(', ')}</p>
          )}
        </>
      )}
    </Modal>
  );
}
