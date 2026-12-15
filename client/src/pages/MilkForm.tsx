import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, qs } from '../lib/api';
import { useApi, useLookups, useSite, useUnsavedWarning } from '../lib/hooks';
import { addDays, fmtDate, litres, supplies, today } from '../lib/format';
import { Card, ErrorBox, PageHeader, Spinner, useToast } from '../components/ui';
import { Field, Input, Select } from '../components/Form';
import { Seg, SiteSelect } from '../components/QuickEntry';
import { LitreInput } from '../components/LitreInput';

/** Daily milk order for one site: choose the vendor, then litres and millilitres of each milk they supply */
export default function MilkForm() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const lk = useLookups();
  const [siteOverride, setSiteOverride] = useState('');
  const [siteId, chooseSite] = useSite(siteOverride);
  const tomorrow = addDays(today(), 1);
  const [day, setDay] = useState(tomorrow);
  const [pickedVendor, setPickedVendor] = useState('');
  const [qtys, setQtys] = useState<Record<number, string>>({});
  const [notes, setNotes] = useState('');
  const [plan, setPlan] = useState<Record<number, any>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    api(`/indents/${id}`).then((d) => {
      setSiteOverride(String(d.site_id));
      setDay(d.required_date < today() ? addDays(today(), 1) : d.required_date);
      setPickedVendor(d.vendor_id ? String(d.vendor_id) : '');
      setNotes(d.notes ?? '');
      setQtys(Object.fromEntries(d.lines.map((l: any) => [l.item_id, String(l.qty_requested)])));
    }).catch((e) => setErr(e.message));
  }, [id]);

  useEffect(() => {
    if (!siteId) return;
    api<any>(`/planner${qs({ site_id: siteId, for_date: day, only_short: false })}`)
      .then((d) => setPlan(Object.fromEntries(d.rows.map((r: any) => [r.item_id, r]))))
      .catch(() => setPlan({}));
  }, [siteId, day]);

  const already = useApi<any[]>(siteId ? `/milk/indents${qs({ site_id: siteId, from: day, to: day })}` : null);
  const same = (already.data ?? []).filter((x) => String(x.id) !== id && !['REJECTED', 'CANCELLED'].includes(x.status));

  const milk = (lk?.items ?? []).filter((i) => i.is_milk);
  // vendors mapped to milk first, then vendors with no products listed yet; vendors of other goods are left out
  const vendors = (lk?.vendors ?? []).filter((v) => milk.some((m) => supplies(v, m.id))).sort((a, b) => Number(!a.item_ids.length) - Number(!b.item_ids.length));
  const mapped = vendors.filter((v) => v.item_ids.length);
  const vendorId = pickedVendor || (mapped.length === 1 ? String(mapped[0].id) : '');
  const vendor = vendors.find((v) => String(v.id) === vendorId);
  const products = vendor ? milk.filter((m) => supplies(vendor, m.id)) : [];
  const picked = products.filter((p) => Number(qtys[p.id]) > 0);
  const total = picked.reduce((a, p) => a + Number(qtys[p.id]), 0);
  useUnsavedWarning(picked.length > 0 && !busy);

  // Save sits below the list, so the box at the top may be out of view
  const fail = (m: string) => { setErr(m); toast(m, 'err'); };
  const save = async (submit: boolean) => {
    setErr('');
    if (!siteId) return fail('Choose a site');
    if (!vendor) return fail('Choose the milk vendor');
    if (!picked.length) return fail('Enter a quantity for at least one milk product');
    setBusy(true);
    try {
      const body = { site_id: Number(siteId), vendor_id: vendor.id, required_date: day, notes, submit, lines: picked.map((p) => ({ item_id: p.id, qty: Number(qtys[p.id]) })) };
      const r = id ? (await api(`/milk/indents/${id}`, { method: 'PUT', body }), { id }) : await api<{ id: number }>('/milk/indents', { body });
      toast(submit ? 'Milk indent sent to the Ops Head' : 'Draft saved');
      nav(`/indents/${r.id}`);
    } catch (e: any) {
      fail(e.message);
      setBusy(false);
    }
  };

  if (!lk) return <Spinner />;
  return (
    <>
      <PageHeader title={id ? 'Edit milk indent' : 'New milk indent'} subtitle="Choose the vendor, then enter litres and millilitres for each milk." back="/milk" />
      <Card>
        <div className="stack" style={{ gap: '.75rem' }}>
          <ErrorBox>{err}</ErrorBox>
          <div className="entry-head">
            <div className="site"><SiteSelect value={siteId} disabled={!!id} onChange={(v) => { setSiteOverride(v); chooseSite(v); }} /></div>
            <Seg label="Needed on" value={day} onChange={setDay} options={[{ value: today(), label: 'Today' }, { value: tomorrow, label: 'Tomorrow' }]} />
            <Input type="date" min={today()} value={day} onChange={(e) => setDay(e.target.value)} aria-label="Needed on date" />
          </div>
          {same.length > 0 && (
            <div className="alert-box warn">Milk is already indented for this site on {fmtDate(day)}:{' '}
              {same.map((x, i) => <span key={x.id}>{i > 0 && ', '}<Link to={`/indents/${x.id}`}>{x.indent_no}</Link> ({x.vendor_name ?? 'no vendor'}, {litres(x.total_qty)})</span>)}. A new one is added on top of it.</div>
          )}
          {!milk.length ? (
            <div className="alert-box info">No milk products yet. In Item master, add each type of milk with unit LTR and tick <strong>Milk product</strong>.</div>
          ) : !vendors.length ? (
            <div className="alert-box info">No vendor supplies milk yet. In Vendor master, add the milk under <strong>Products supplied</strong>.</div>
          ) : (
            <Field label="Vendor" required hint={vendor && !vendor.item_ids.length ? 'No products are listed for this vendor, so every milk is shown. List them in Vendor master.' : undefined}>
              <Select value={vendorId} placeholder="Select vendor…" onChange={(e) => setPickedVendor(e.target.value)} options={vendors.map((v) => ({ value: v.id, label: v.name }))} />
            </Field>
          )}
          {vendor && (
            <div className="sheet">
              {products.map((p) => {
                const s = plan[p.id];
                const on = Number(qtys[p.id]) > 0;
                const set = (v: string) => setQtys((q) => ({ ...q, [p.id]: v }));
                return (
                  <div key={p.id} className={`sheet-row ${on ? 'picked' : ''}`}>
                    <div className="sheet-item"><strong>{p.name}</strong>
                      {s && <div className="sheet-info">In stock {litres(s.stock)} · uses {litres(s.avg_daily_use)} a day</div>}</div>
                    {!on && s?.suggested_qty > 0 && <button type="button" className="chip chip-add" onClick={() => set(String(s.suggested_qty))}>Add {litres(s.suggested_qty)}</button>}
                    <div className="sheet-qty"><LitreInput label={p.name} value={qtys[p.id] ?? ''} onChange={set} /></div>
                  </div>
                );
              })}
            </div>
          )}
          <Field label="Note (optional)"><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Delivery time, event…" /></Field>
        </div>
      </Card>
      <div className="action-bar">
        <span className="small grow"><strong>Total {litres(total)}</strong> <span className="muted">· {picked.length} {picked.length === 1 ? 'product' : 'products'}</span></span>
        <button className="btn btn-ghost" disabled={busy} onClick={() => save(false)}>Save draft</button>
        <button className="btn" disabled={busy} onClick={() => save(true)}>{busy ? 'Saving…' : 'Submit for approval'}</button>
      </div>
    </>
  );
}
