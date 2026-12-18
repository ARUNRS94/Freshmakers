import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, qs } from '../lib/api';
import { useApi, useLookups, useSite, useUnsavedWarning } from '../lib/hooks';
import { addDays, dayLabel, fmtDate, litres, MILK_DAYS_AHEAD, milkDays, serves, supplies, today, wholeLitres } from '../lib/format';
import { Card, ErrorBox, Icon, PageHeader, Spinner, useToast } from '../components/ui';
import { Field, Input, Modal } from '../components/Form';
import { useAuth } from '../lib/auth';
import { SiteSelect } from '../components/QuickEntry';
import { LitreInput } from '../components/LitreInput';

/** Daily milk order for one site: add each milk from the list, then its quantity.
 *  With `local` it is bought from a nearby shop today: no approval, and its GRN is next. */
export default function MilkForm({ local }: { local?: boolean }) {
  const canReceive = useAuth().allowed('dispatch_receive', 'edit');
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const lk = useLookups();
  const [siteOverride, setSiteOverride] = useState('');
  const [siteId, chooseSite] = useSite(siteOverride);
  const tomorrow = addDays(today(), 1);
  const [day, setDay] = useState(local ? today() : tomorrow);
  const [rows, setRows] = useState<{ id: number; q: string }[]>([]); // in the order they were added
  const [notes, setNotes] = useState('');
  const [plan, setPlan] = useState<Record<number, any>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!id) return;
    api(`/indents/${id}`).then((d) => {
      setSiteOverride(String(d.site_id));
      setDay(d.required_date >= today() && d.required_date <= addDays(today(), MILK_DAYS_AHEAD) ? d.required_date : addDays(today(), 1)); // an old draft moves to tomorrow
      setNotes(d.notes ?? '');
      setRows(d.lines.map((l: any) => ({ id: l.item_id, q: String(l.qty_requested) })));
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

  // the milks supplied by the vendors mapped to this site, in stock or not. A site with no vendor mapped can order any.
  const allMilk = (lk?.items ?? []).filter((i) => i.is_milk).sort((a, b) => a.name.localeCompare(b.name));
  const siteVendors = (lk?.vendors ?? []).filter((v) => v.site_ids.includes(Number(siteId)));
  const milk = allMilk.filter((i) => !siteVendors.length || siteVendors.some((v) => supplies(v, i.id)));
  const dropped = allMilk.filter((i) => rows.some((r) => r.id === i.id) && !milk.includes(i));
  const picked = rows.flatMap((r) => { const p = milk.find((m) => m.id === r.id); return p ? [{ p, q: r.q }] : []; });
  const left = milk.filter((m) => !rows.some((r) => r.id === m.id));
  // who the order goes to: the one vendor for everything picked (the server fills in the same one), else whoever it could be
  const able = (lk?.vendors ?? []).filter((v) => picked.length > 0 && serves(v, siteId) && picked.every((r) => v.item_ids.includes(r.p.id)));
  const ableHere = able.filter((v) => v.site_ids.includes(Number(siteId)));
  const sole = ableHere.length ? ableHere : able;
  const vendorText = (sole.length === 1 ? sole : siteVendors.filter((v) => milk.some((i) => supplies(v, i.id)))).map((v) => v.name).join(' or ');
  const total = picked.reduce((a, r) => a + Number(r.q || 0), 0);
  useUnsavedWarning(picked.length > 0 && !busy);

  // Save sits below the list, so the box at the top may be out of view
  const fail = (m: string) => { setErr(m); toast(m, 'err'); };
  const check = () => {
    setErr('');
    if (!siteId) return fail('Choose a site');
    if (!picked.length) return fail('Select at least one milk product');
    const empty = picked.find((r) => !(Number(r.q) > 0));
    if (empty) return fail(`Enter a quantity for ${empty.p.name}, or remove it`);
    const part = picked.find((r) => !wholeLitres(r.q));
    if (part) return fail(`${part.p.name}: enter whole litres only`);
    return true;
  };
  const save = async (submit: boolean) => {
    if (!check()) return;
    setConfirming(false);
    setBusy(true);
    try {
      if (local) {
        const r = await api<{ id: number; indent_no: string }>('/milk/indents', { body: { local: true, site_id: Number(siteId), notes, lines: picked.map((r) => ({ item_id: r.p.id, qty: Number(r.q) })) } });
        toast(`${r.indent_no} added to Milk indents as approved`);
        return nav(submit ? `/milk/${r.id}/receive` : `/milk?status=ALL&day=${today()}`);
      }
      const body = { site_id: Number(siteId), required_date: day, notes, submit, lines: picked.map((r) => ({ item_id: r.p.id, qty: Number(r.q) })) };
      const r = id ? (await api(`/milk/indents/${id}`, { method: 'PUT', body }), { id }) : await api<{ id: number }>('/milk/indents', { body });
      toast(submit ? 'Milk indent sent to the Ops Head' : 'Draft saved');
      nav(`/milk/${r.id}`);
    } catch (e: any) {
      fail(e.message);
      setBusy(false);
    }
  };

  if (!lk) return <Spinner />;
  return (
    <>
      <PageHeader title={local ? 'Buy locally' : id ? 'Edit milk indent' : 'New milk indent'} back="/milk"
        subtitle={local ? 'Milk bought from a nearby shop today. It is approved at once, and the site GRN is next.' : 'Select each milk you need and set its quantity.'} />
      <Card>
        <div className="stack" style={{ gap: '.75rem' }}>
          <ErrorBox>{err}</ErrorBox>
          <div className="entry-head">
            <div className="site"><SiteSelect value={siteId} disabled={!!id} onChange={(v) => { setSiteOverride(v); chooseSite(v); }} /></div>
            {local ? <div className="input input-static" style={{ width: 'auto' }} aria-label="Bought from">Local Vendor</div>
              : <label className="row gap small">Needed on
                <select className="input" style={{ width: 'auto' }} aria-label="Needed on" value={day} onChange={(e) => setDay(e.target.value)}>
                  {milkDays().map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select></label>}
          </div>
          {!local && siteId && milk.length > 0 && (
            <div className="alert-box info">{vendorText ? <>Vendor for this indent: <strong>{vendorText}</strong></> : 'No vendor is mapped to this site, so the vendor is chosen when the milk arrives.'}</div>
          )}
          {same.length > 0 && (
            <div className="alert-box warn">Milk is already indented for this site on {fmtDate(day)}:{' '}
              {same.map((x, i) => <span key={x.id}>{i > 0 && ', '}<Link to={`/milk/${x.id}`}>{x.indent_no}</Link> ({litres(x.total_qty)})</span>)}. A new one is added on top of it.</div>
          )}
          {dropped.length > 0 && <div className="alert-box warn">{siteVendors.map((v) => v.name).join(', ')} does not supply {dropped.map((i) => i.name).join(', ')}, so it is left out of this indent.</div>}
          {!allMilk.length ? (
            <div className="alert-box info">No milk products yet. In Item master, add each type of milk with unit LTR and tick <strong>Milk product</strong>.</div>
          ) : !milk.length ? (
            <div className="alert-box info">{siteVendors.map((v) => v.name).join(', ')} is mapped to this site but supplies no milk. Add the milk under <strong>Products supplied</strong> in Vendor master.</div>
          ) : (
            <>
              {left.length > 0 && (
                <Field label={picked.length ? 'Add another milk' : 'Milk product'}>
                  <select className="input" value="" onChange={(e) => e.target.value && setRows((r) => [...r, { id: Number(e.target.value), q: '' }])}>
                    <option value="">Select milk to add…</option>
                    {left.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </Field>
              )}
              {picked.length > 0 && (
                <div className="sheet">
                  {picked.map(({ p, q }) => {
                    const s = plan[p.id];
                    const set = (v: string) => setRows((r) => r.map((x) => (x.id === p.id ? { ...x, q: v } : x)));
                    return (
                      <div key={p.id} className={`sheet-row milk-row ${Number(q) > 0 ? 'picked' : ''}`}>
                        <div className="sheet-item"><strong>{p.name}</strong>
                          {s && <div className="sheet-info">In stock {litres(s.stock)} · uses {litres(s.avg_daily_use)} a day</div>}</div>
                        {!(Number(q) > 0) && s?.suggested_qty > 0 && <button type="button" className="chip chip-add" onClick={() => set(String(Math.ceil(s.suggested_qty)))}>Suggested {litres(Math.ceil(s.suggested_qty))}</button>}
                        <LitreInput label={p.name} value={q} onChange={set} />
                        <button type="button" className="icon-btn danger" aria-label={`Remove ${p.name}`} onClick={() => setRows((r) => r.filter((x) => x.id !== p.id))}><Icon name="x" size={16} /></button>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
          <Field label="Note (optional)"><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={local ? 'Why it was bought locally, shop name…' : 'Delivery time, event…'} /></Field>
        </div>
      </Card>
      <div className="action-bar">
        <span className="small grow"><strong>Total {litres(total)}</strong> <span className="muted">· {picked.length} {picked.length === 1 ? 'product' : 'products'}</span></span>
        {local ? <>
          <button className={`btn ${canReceive ? 'btn-ghost' : ''}`} disabled={busy} onClick={() => save(false)}>{canReceive ? 'Save, GRN later' : 'Save'}</button>
          {canReceive && <button className="btn" disabled={busy} onClick={() => save(true)}>{busy ? 'Saving…' : 'Continue to GRN'}</button>}
        </> : <>
          <button className="btn btn-ghost" disabled={busy} onClick={() => save(false)}>Save draft</button>
          <button className="btn" disabled={busy} onClick={() => check() && setConfirming(true)}>{busy ? 'Saving…' : 'Submit indent'}</button>
        </>}
      </div>
      <Modal open={confirming} onClose={() => setConfirming(false)} title="Check and submit this milk indent"
        footer={<><button className="btn btn-ghost" onClick={() => setConfirming(false)}>Go back and change</button><button className="btn" disabled={busy} onClick={() => save(true)}>Confirm and submit</button></>}>
        <div className="stack" style={{ gap: '.75rem' }}>
          <div className="confirm-day">
            <span className="muted small">Needed on</span>
            <strong>{new Date(day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</strong>
            {day !== tomorrow && <span className="small text-warn">{day === today() ? 'This is for today, not tomorrow.' : `${dayLabel(day)} is not tomorrow. Check this is the day you need it.`}</span>}
          </div>
          <div className="small"><span className="muted">Site:</span> <strong>{lk.sites.find((s) => String(s.id) === String(siteId))?.name}</strong>{vendorText && <> · <span className="muted">Vendor:</span> {vendorText}</>}</div>
          <table className="table">
            <thead><tr><th>Milk</th><th className="ta-right">Quantity</th></tr></thead>
            <tbody>
              {picked.map(({ p, q }) => <tr key={p.id}><td>{p.name}</td><td className="ta-right"><strong>{litres(Number(q))}</strong></td></tr>)}
              <tr><td><strong>Total</strong></td><td className="ta-right"><strong>{litres(total)}</strong></td></tr>
            </tbody>
          </table>
          {notes && <div className="small"><span className="muted">Note:</span> {notes}</div>}
          {same.length > 0 && <div className="alert-box warn small">This site already has {same.map((x) => `${x.indent_no} (${litres(x.total_qty)})`).join(', ')} for this day. This one is added on top.</div>}
        </div>
      </Modal>
    </>
  );
}
