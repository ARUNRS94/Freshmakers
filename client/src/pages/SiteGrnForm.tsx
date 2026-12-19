import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useApi, useLookups, useUnsavedWarning } from '../lib/hooks';
import { addDays, litres, nowTime, qty as plainQty, serves, supplies, today } from '../lib/format';
import { Card, ErrorBox, PageHeader, Spinner, useToast } from '../components/ui';
import { Field, Input, Select } from '../components/Form';
import { PAY_MODES, Seg } from '../components/QuickEntry';
import { LitreInput } from '../components/LitreInput';
import { PhotoInput } from '../components/GrnPhotos';

/** Site GRN for an approved direct-from-vendor indent (e.g. milk): the vendor delivers straight to the site */
export default function SiteGrnForm() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const lk = useLookups();
  const { data: d, error } = useApi<any>(`/indents/${id}`);
  const [vendorId, setVendorId] = useState('');
  const [day, setDay] = useState(today());
  const [time, setTime] = useState(nowTime());
  const [mode, setMode] = useState('CASH');
  const [billNo, setBillNo] = useState('');
  const [notes, setNotes] = useState('');
  const [vals, setVals] = useState<Record<number, { q: string; r: string }>>({});
  const [photos, setPhotos] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const milk = d?.kind === 'MILK';
  const local: boolean = !!d?.bought_locally;
  const page = `/${milk ? 'milk' : 'indents'}/${id}`;
  const qty = (v: unknown, uom?: string) => (milk ? litres(v) : plainQty(v, uom));
  // only vendors who deliver to this site and supply something on this indent, plus the one it was ordered from
  const vendors = (lk?.vendors ?? []).filter((v) => v.id === d?.vendor_id || (v.vendor_type !== 'LOCAL_MARKET' && serves(v, d?.site_id) && (d?.lines ?? []).some((l: any) => supplies(v, l.item_id)))).sort((a, b) => Number(a.vendor_type !== 'REGULAR') - Number(b.vendor_type !== 'REGULAR'));
  // with several possible vendors nobody is assumed, since a bill is raised in the vendor's name
  const vendor = local ? String(d.vendor_id) : vendorId || String(d?.likely_vendor_id ?? (vendors.length === 1 ? vendors[0].id : ''));
  const chosen = vendors.find((v) => String(v.id) === vendor);
  const shown: any[] = (d?.lines ?? []).filter((l: any) => !chosen || chosen.id === d.vendor_id || supplies(chosen, l.item_id));

  // an agreed rate is applied by the server and not shown here; a rate is asked for only where none is agreed
  const needsRate = (l: any) => !!vendor && !(l.agreed_since?.[vendor] && l.agreed_since[vendor] <= day);
  const askRate = shown.some(needsRate);

  useEffect(() => {
    if (!d || !lk) return;
    setVals(Object.fromEntries(d.lines.map((l: any) => {
      const pending = Math.max(0, (l.qty_approved ?? l.qty_requested) - l.qty_fulfilled);
      const std = lk.items.find((i) => i.id === l.item_id)?.std_purchase_rate ?? 0;
      const left = d.kind === 'MILK' ? Math.floor(pending) : Math.round(pending * 1000) / 1000; // milk in whole litres
      return [l.id, { q: left > 0 ? String(left) : '', r: String(std) }];
    })));
  }, [d, lk]);

  const entered = shown.filter((l) => Number(vals[l.id]?.q) > 0).length;
  // less than ordered (after this GRN) has to be explained in the remarks
  const short = shown.filter((l: any) => Number(l.qty_fulfilled) + Number(vals[l.id]?.q || 0) < Number(l.qty_approved ?? l.qty_requested) - 1e-9);
  useUnsavedWarning(entered > 0 && !busy);
  if (!d) return error ? <ErrorBox>{error}</ErrorBox> : <Spinner />;

  const save = async () => {
    setErr('');
    if (!time) return setErr('Enter the time the goods arrived');
    if (!vendor) return setErr('Choose the vendor who delivered');
    if (!entered) return setErr('Enter the quantity received for at least one item');
    if (short.length && !notes.trim()) return setErr(`Less than ordered of ${short.map((l: any) => l.item_name).join(', ')}. Say why in Remarks / notes.`);
    const unpriced = local && shown.find((l) => Number(vals[l.id]?.q) > 0 && !(Number(vals[l.id]?.r) > 0));
    if (unpriced) return setErr(`Enter the rate paid for ${unpriced.item_name}`);
    setBusy(true);
    try {
      const r = await api<{ receipt_no: string }>(`/indents/${id}/receive`, { body: { vendor_id: Number(vendor), receipt_date: day, receipt_time: time, bill_no: billNo, notes: notes.trim() || undefined, photos, ...(local ? { payment_mode: mode } : {}),
        lines: shown.filter((l: any) => Number(vals[l.id]?.q) > 0).map((l: any) => ({ indent_line_id: l.id, qty: Number(vals[l.id].q), ...(needsRate(l) ? { rate: Number(vals[l.id].r || 0) } : {}) })) } });
      toast(`${r.receipt_no} saved. Stock added to the site.`);
      nav(page);
    } catch (e: any) {
      setErr(e.message);
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader back={page} title="Site GRN" subtitle={`${d.indent_no} · ${d.site_name} · ${local ? 'bought locally' : 'delivered direct by the vendor'}`} />
      <Card>
        <div className="stack" style={{ gap: '.75rem' }}>
          <ErrorBox>{err}</ErrorBox>
          <div className="entry-head">
            <div className="site">
              {local ? <div className="input input-static" aria-label="Vendor">{d.vendor_name}</div> : <Select value={vendor} aria-label="Vendor" placeholder={vendor ? undefined : 'Vendor who delivered…'} onChange={(e) => setVendorId(e.target.value)} options={vendors.map((v) => ({ value: v.id, label: v.name }))} />}
            </div>
            <Seg label="Day" value={day} onChange={setDay} options={[{ value: addDays(today(), -1), label: 'Yesterday' }, { value: today(), label: 'Today' }]} />
            <Input type="date" max={today()} value={day} onChange={(e) => setDay(e.target.value)} aria-label="Receipt date" />
          </div>
          <div className="form-grid">
            <Field label="GRN time" required hint="When the goods arrived"><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
            <Field label="Vendor bill / delivery note no."><Input value={billNo} onChange={(e) => setBillNo(e.target.value)} /></Field>
          </div>
          <Field label="Remarks / notes" required={short.length > 0} hint={short.length ? `Required: less than ordered of ${short.map((l: any) => l.item_name).join(', ')}. Say why (vendor short, damaged, not needed…)` : 'Optional: damage, who delivered…'}><textarea className="input" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          {local && <div className="entry-head"><span className="muted small">Paid by</span><Seg label="Payment" value={mode} onChange={setMode} options={PAY_MODES} /></div>}
          <PhotoInput value={photos} onChange={setPhotos} />
          {askRate && !local && <div className="alert-box info small">{chosen?.name} has no agreed rate for {shown.filter(needsRate).map((l) => l.item_name).join(', ')}, so enter the rate on the bill. Adding it in Vendor rates fills it in next time.</div>}
          <div className="dt-scroll">
            <table className="table">
              <thead><tr><th>Item</th><th className="ta-right">Approved</th><th className="ta-right">Received so far</th><th>Received now</th>{askRate && <th>{milk ? 'Rate per litre (₹)' : 'Rate (₹)'}</th>}</tr></thead>
              <tbody>
                {shown.map((l: any) => {
                  const v = vals[l.id] ?? { q: '', r: '' };
                  const up = (p: Partial<typeof v>) => setVals({ ...vals, [l.id]: { ...v, ...p } });
                  return (
                    <tr key={l.id}>
                      <td className="td-primary" data-label="Item">{l.item_name}</td>
                      <td className="ta-right" data-label="Approved">{qty(l.qty_approved ?? l.qty_requested, l.uom)}</td>
                      <td className="ta-right" data-label="Received so far">{qty(l.qty_fulfilled, l.uom)}</td>
                      <td data-label="Received now">{milk ? <LitreInput label={`${l.item_name} received`} value={v.q} onChange={(q) => up({ q })} /> : <input className="input" type="number" inputMode="decimal" min="0" step="any" value={v.q} onChange={(e) => up({ q: e.target.value })} aria-label={`${l.item_name} received`} />}</td>
                      {askRate && <td data-label="Rate">{needsRate(l) ? <input className="input" type="number" inputMode="decimal" min="0" step="any" value={v.r} onChange={(e) => up({ r: e.target.value })} aria-label={`${l.item_name} rate`} /> : <span className="muted">As agreed</span>}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </Card>
      <div className="action-bar">
        <span className="small grow"><strong>{entered} {entered === 1 ? 'item' : 'items'}</strong> <span className="muted">· stock is added to the site and a vendor bill is created</span></span>
        <button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save site GRN'}</button>
      </div>
    </>
  );
}
