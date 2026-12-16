import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useApi, useLookups, useUnsavedWarning } from '../lib/hooks';
import { addDays, money, nowTime, qty, serves, supplies, today } from '../lib/format';
import { Card, ErrorBox, PageHeader, Spinner, useToast } from '../components/ui';
import { Field, Input, Select } from '../components/Form';
import { Seg } from '../components/QuickEntry';
import { PhotoInput } from '../components/GrnPhotos';

export const PAY_MODES = [{ value: 'CASH', label: 'Cash' }, { value: 'UPI', label: 'UPI' }, { value: 'CARD', label: 'Card' }, { value: 'CREDIT', label: 'Pay later' }];

/** GRN for a local indent: what was bought, from which shop, at what rate and how it was paid */
export default function LocalGrn() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const lk = useLookups();
  const { data: d, error } = useApi<any>(`/indents/${id}`);
  const [pickedVendor, setPickedVendor] = useState('');
  const [day, setDay] = useState(today());
  const [time, setTime] = useState(nowTime());
  const [mode, setMode] = useState('CASH');
  const [billNo, setBillNo] = useState('');
  const [edits, setEdits] = useState<Record<number, { q?: string; r?: string }>>({});
  const [photos, setPhotos] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const lines: any[] = d?.lines ?? [];
  // shops first, then regular vendors who supply something on this indent
  const vendors = (lk?.vendors ?? []).filter((v) => serves(v, d?.site_id) && lines.some((l) => supplies(v, l.item_id)))
    .sort((a, b) => Number(b.vendor_type === 'LOCAL_MARKET') - Number(a.vendor_type === 'LOCAL_MARKET'));
  const vendor = vendors.find((v) => String(v.id) === pickedVendor) ?? vendors.find((v) => v.vendor_type === 'LOCAL_MARKET');
  const shown = lines.filter((l) => !vendor || supplies(vendor, l.item_id));
  const val = (l: any) => {
    const pending = Math.max(0, Math.round((l.qty_requested - l.qty_fulfilled) * 1000) / 1000);
    const std = lk?.items.find((i) => i.id === l.item_id)?.std_purchase_rate;
    return { q: pending ? String(pending) : '', r: std ? String(std) : '', ...edits[l.id] };
  };
  const bought = shown.map((l) => ({ ...val(l), item_id: l.item_id, name: l.item_name })).filter((l) => Number(l.q) > 0);
  const total = bought.reduce((a, l) => a + Number(l.q) * Number(l.r || 0), 0);
  useUnsavedWarning(bought.length > 0 && !busy);

  if (!d || !lk) return error ? <ErrorBox>{error}</ErrorBox> : <Spinner />;
  if (!d.permissions.canReceive) return <Navigate to={`/local-purchases/${id}`} replace />;

  const fail = (m: string) => { setErr(m); toast(m, 'err'); };
  const save = async () => {
    setErr('');
    if (!vendor) return fail('Choose where it was bought from');
    if (!time) return fail('Enter the GRN time');
    if (!bought.length) return fail('Enter the quantity received for at least one item');
    const free = bought.find((l) => l.r === '');
    if (free) return fail(`Enter the rate paid for ${free.name}`);
    setBusy(true);
    try {
      const r = await api<{ lp_no: string }>(`/local-purchases/indents/${id}/receive`, { body: { vendor_id: vendor.id, receipt_date: day, receipt_time: time,
        payment_mode: mode, bill_no: billNo, photos, lines: bought.map((l) => ({ item_id: l.item_id, qty: Number(l.q), rate: Number(l.r) })) } });
      toast(`${r.lp_no} saved. Stock added to the site.`);
      nav(`/local-purchases/${id}`);
    } catch (e: any) {
      fail(e.message);
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader back={`/local-purchases/${id}`} title="Local GRN" subtitle={`${d.indent_no} · ${d.site_name} · bought locally`} />
      <Card>
        <div className="stack" style={{ gap: '.75rem' }}>
          <ErrorBox>{err}</ErrorBox>
          <div className="entry-head">
            <div className="site">
              <Select value={String(vendor?.id ?? '')} aria-label="Bought from" placeholder={vendor ? undefined : 'Bought from…'} onChange={(e) => setPickedVendor(e.target.value)}
                options={vendors.map((v) => ({ value: v.id, label: `${v.name}${v.vendor_type === 'LOCAL_MARKET' ? '' : ' (vendor)'}` }))} />
            </div>
            <Seg label="Payment" value={mode} onChange={setMode} options={PAY_MODES} />
          </div>
          <div className="entry-head">
            <Seg label="Day" value={day} onChange={setDay} options={[{ value: addDays(today(), -1), label: 'Yesterday' }, { value: today(), label: 'Today' }]} />
            <Input type="date" max={today()} value={day} onChange={(e) => setDay(e.target.value)} aria-label="Receipt date" />
          </div>
          <div className="form-grid">
            <Field label="GRN time" required><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
            <Field label="Bill no."><Input value={billNo} onChange={(e) => setBillNo(e.target.value)} /></Field>
          </div>
          <PhotoInput value={photos} onChange={setPhotos} />
          {shown.length < lines.length && <div className="alert-box info small">{vendor?.name} does not supply {lines.filter((l) => !shown.includes(l)).map((l) => l.item_name).join(', ')}. Record another GRN for what was bought elsewhere.</div>}
          <div className="dt-scroll">
            <table className="table">
              <thead><tr><th>Item</th><th className="ta-right">Ordered</th><th className="ta-right">Received so far</th><th>Received now</th><th>Rate (₹)</th></tr></thead>
              <tbody>
                {shown.map((l) => {
                  const v = val(l);
                  const up = (p: { q?: string; r?: string }) => setEdits({ ...edits, [l.id]: { ...edits[l.id], ...p } });
                  return (
                    <tr key={l.id}>
                      <td className="td-primary" data-label="Item">{l.item_name}</td>
                      <td className="ta-right" data-label="Ordered">{qty(l.qty_requested, l.uom)}</td>
                      <td className="ta-right" data-label="Received so far">{qty(l.qty_fulfilled, l.uom)}</td>
                      <td data-label="Received now"><input className="input" type="number" inputMode="decimal" min="0" step="any" value={v.q} onChange={(e) => up({ q: e.target.value })} aria-label={`${l.item_name} received`} /></td>
                      <td data-label="Rate"><input className="input" type="number" inputMode="decimal" min="0" step="any" value={v.r} onChange={(e) => up({ r: e.target.value })} aria-label={`${l.item_name} rate`} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </Card>
      <div className="action-bar">
        <span className="small grow"><strong>Total {money(total, true)}</strong> <span className="muted">· {bought.length} {bought.length === 1 ? 'item' : 'items'}</span></span>
        <button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save GRN'}</button>
      </div>
    </>
  );
}
