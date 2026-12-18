import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useLookups } from '../lib/hooks';
import { today, wholeLitres } from '../lib/format';
import { ErrorBox, Icon, useToast } from './ui';
import { Field, Input, Modal } from './Form';
import { LitreInput } from './LitreInput';

/** A quantity box: whole litres for milk, decimals for anything else */
function QtyBox({ milk, value, onChange, label }: { milk: boolean; value: string; onChange: (v: string) => void; label: string }) {
  return milk ? <LitreInput label={label} value={value} onChange={onChange} />
    : <input className="input" style={{ maxWidth: 110 }} type="number" min="0" step="any" inputMode="decimal" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)} />;
}

interface Row { id?: number; item_id: number; name: string; uom: string; requested: string; approved: string; wasApproved: number | null; received: number }

/** Admin only: correct an indent at any stage. Products with nothing received can be taken off. */
export function EditIndent({ d, open, onClose, onSaved }: { d: any; open: boolean; onClose: () => void; onSaved: () => void }) {
  const lk = useLookups();
  const toast = useToast();
  const milk = d.kind === 'MILK';
  const approvedStage = !['DRAFT', 'PENDING'].includes(d.status);
  const [day, setDay] = useState('');
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErr('');
    setDay(d.required_date);
    setNotes(d.notes ?? '');
    setRows(d.lines.map((l: any) => ({ id: l.id, item_id: l.item_id, name: l.item_name, uom: l.uom, requested: String(Number(l.qty_requested)),
      approved: String(Number(l.qty_approved ?? l.qty_requested)), wasApproved: l.qty_approved === null ? null : Number(l.qty_approved), received: Number(l.qty_fulfilled) })));
  }, [open, d]);

  const addable = (lk?.items ?? []).filter((i) => (milk ? i.is_milk : !i.is_milk) && !rows.some((r) => r.item_id === i.id)).sort((a, b) => a.name.localeCompare(b.name));
  const up = (i: number, p: Partial<Row>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...p } : r)));

  const save = async () => {
    setErr('');
    if (!day) return setErr('Choose the day it is needed');
    if (!rows.length) return setErr('An indent needs at least one product');
    for (const r of rows) {
      if (!(Number(r.requested) > 0)) return setErr(`Enter a quantity for ${r.name}`);
      if (milk && (!wholeLitres(r.requested) || (approvedStage && r.approved !== '' && !/^\d+$/.test(r.approved)))) return setErr(`${r.name}: whole litres only`);
    }
    setBusy(true);
    try {
      await api(`/indents/${d.id}/admin`, { method: 'PUT', body: {
        required_date: day, notes,
        lines: rows.map((r) => ({ id: r.id, item_id: r.item_id, qty_requested: Number(r.requested),
          // left "as requested" unless it was set apart from the request
          ...(approvedStage ? { qty_approved: r.approved === '' || (r.wasApproved === null && Number(r.approved) === Number(r.requested)) ? null : Number(r.approved) } : {}) })),
      } });
      toast(`${d.indent_no} updated`);
      onSaved();
      onClose();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} wide title={`Edit ${d.indent_no}`}
      footer={<>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
      </>}>
      <div className="stack" style={{ gap: '.75rem' }}>
        <ErrorBox>{err}</ErrorBox>
        <p className="muted small" style={{ margin: 0 }}>Changes are listed in the indent's history and the audit log. The status follows what has been received.</p>
        <div className="form-grid">
          <Field label={milk ? 'Needed on' : 'Required by'} required><Input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
          <Field label="Note"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        </div>
        <div className="dt-scroll">
          <table className="table">
            <thead><tr><th>Product</th><th>Requested</th>{approvedStage && <th>Approved</th>}<th className="ta-right">Received</th><th /></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.item_id}>
                  <td className="td-primary" data-label="Product">{r.name}</td>
                  <td data-label="Requested"><QtyBox milk={milk} value={r.requested} onChange={(v) => up(i, { requested: v, ...(r.approved === r.requested ? { approved: v } : {}) })} label={`${r.name} requested`} /></td>
                  {approvedStage && <td data-label="Approved"><QtyBox milk={milk} value={r.approved} onChange={(v) => up(i, { approved: v })} label={`${r.name} approved`} /></td>}
                  <td className="ta-right" data-label="Received">{r.received ? `${r.received} ${milk ? 'L' : r.uom}` : '—'}</td>
                  <td>{!r.received && <button type="button" className="icon-btn danger" aria-label={`Take ${r.name} off`} onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))}><Icon name="x" size={16} /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {addable.length > 0 && (
          <Field label="Add a product">
            <select className="input" value="" onChange={(e) => {
              const it = addable.find((x) => x.id === Number(e.target.value));
              if (it) setRows((rs) => [...rs, { item_id: it.id, name: it.name, uom: it.uom, requested: '', approved: '', wasApproved: null, received: 0 }]);
            }}>
              <option value="">Select…</option>
              {addable.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
          </Field>
        )}
      </div>
    </Modal>
  );
}

/** Admin only: correct a site GRN. Stock, the vendor bill and the indent follow. */
export function EditGrn({ id, milk, open, onClose, onSaved }: { id: number | null; milk: boolean; open: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [g, setG] = useState<any>(null);
  const [day, setDay] = useState('');
  const [time, setTime] = useState('');
  const [billNo, setBillNo] = useState('');
  const [notes, setNotes] = useState('');
  const [vals, setVals] = useState<Record<number, { q: string; r: string }>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !id) return;
    setG(null);
    setErr('');
    api<any>(`/site-receipts/${id}`).then((x) => {
      setG(x);
      setDay(x.receipt_date);
      setTime(String(x.receipt_time ?? '').slice(0, 5));
      setBillNo(x.bill_no ?? '');
      setNotes(x.notes ?? '');
      setVals(Object.fromEntries(x.lines.map((l: any) => [l.id, { q: String(Number(l.qty)), r: String(Number(l.rate ?? 0)) }])));
    }).catch((e) => setErr(e.message));
  }, [open, id]);

  const save = async () => {
    setErr('');
    if (!g) return;
    const ls = g.lines.map((l: any) => ({ l, q: vals[l.id]?.q ?? '', r: vals[l.id]?.r ?? '' }));
    if (!ls.some((x: any) => Number(x.q) > 0)) return setErr('At least one product needs a quantity received');
    for (const x of ls) {
      if (x.q === '' || !(Number(x.q) >= 0)) return setErr(`Enter the quantity for ${x.l.item_name}, or 0 to take it off`);
      if (milk && !/^\d+$/.test(x.q)) return setErr(`${x.l.item_name}: whole litres only`);
      if (x.r === '' || !(Number(x.r) >= 0)) return setErr(`Enter the rate for ${x.l.item_name}`);
    }
    setBusy(true);
    try {
      await api(`/site-receipts/${g.id}`, { method: 'PUT', body: {
        receipt_date: day, receipt_time: time || null, bill_no: billNo, notes,
        lines: ls.map((x: any) => ({ id: x.l.id, qty: Number(x.q), rate: Number(x.r) })),
      } });
      toast(`${g.receipt_no} updated. Stock and the vendor bill were corrected.`);
      onSaved();
      onClose();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} wide title={g ? `Edit ${g.receipt_no}` : 'Edit GRN'}
      footer={<>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={busy || !g} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
      </>}>
      <div className="stack" style={{ gap: '.75rem' }}>
        <ErrorBox>{err}</ErrorBox>
        {g && <>
          <p className="muted small" style={{ margin: 0 }}>{g.vendor_name} · {g.site_name}. Saving corrects the site's stock, the vendor bill{g.vendor_name === 'Local Vendor' ? ' and the payment made' : ''}, and the indent. A quantity of 0 takes the product off.</p>
          <div className="form-grid">
            <Field label="Received on" required><Input type="date" max={today()} value={day} onChange={(e) => setDay(e.target.value)} /></Field>
            <Field label="GRN time"><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
            <Field label="Vendor bill / delivery note no."><Input value={billNo} onChange={(e) => setBillNo(e.target.value)} /></Field>
          </div>
          <Field label="Remarks / notes"><textarea className="input" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          <div className="dt-scroll">
            <table className="table">
              <thead><tr><th>Product</th><th>Received</th><th>{milk ? 'Rate per litre (₹)' : 'Rate (₹)'}</th></tr></thead>
              <tbody>
                {g.lines.map((l: any) => {
                  const v = vals[l.id] ?? { q: '', r: '' };
                  const set = (p: Partial<typeof v>) => setVals({ ...vals, [l.id]: { ...v, ...p } });
                  return (
                    <tr key={l.id}>
                      <td className="td-primary" data-label="Product">{l.item_name}</td>
                      <td data-label="Received"><QtyBox milk={milk} value={v.q} onChange={(q) => set({ q })} label={`${l.item_name} received`} /></td>
                      <td data-label="Rate"><input className="input" style={{ maxWidth: 110 }} type="number" min="0" step="0.01" inputMode="decimal" value={v.r} aria-label={`${l.item_name} rate`} onChange={(e) => set({ r: e.target.value })} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>}
      </div>
    </Modal>
  );
}
