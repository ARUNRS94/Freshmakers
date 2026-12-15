import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useApi, useLookups, useUnsavedWarning } from '../lib/hooks';
import { addDays, litres, money, qty as plainQty, supplies, today } from '../lib/format';
import { Card, ErrorBox, PageHeader, Spinner, useToast } from '../components/ui';
import { Field, Input, Select } from '../components/Form';
import { Seg } from '../components/QuickEntry';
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
  const [billNo, setBillNo] = useState('');
  const [vals, setVals] = useState<Record<number, { q: string; r: string }>>({});
  const [photos, setPhotos] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const milk = d?.kind === 'MILK';
  const qty = (v: unknown, uom?: string) => (milk ? litres(v) : plainQty(v, uom));
  // only vendors who supply something on this indent, plus the one it was ordered from
  const vendors = (lk?.vendors ?? []).filter((v) => v.id === d?.vendor_id || (d?.lines ?? []).some((l: any) => supplies(v, l.item_id))).sort((a, b) => Number(a.vendor_type !== 'REGULAR') - Number(b.vendor_type !== 'REGULAR'));
  // with several possible vendors nobody is assumed, since a bill is raised in the vendor's name
  const vendor = vendorId || String(d?.vendor_id ?? (vendors.length === 1 ? vendors[0].id : ''));
  const chosen = vendors.find((v) => String(v.id) === vendor);
  const shown: any[] = (d?.lines ?? []).filter((l: any) => !chosen || chosen.id === d.vendor_id || supplies(chosen, l.item_id));

  useEffect(() => {
    if (!d || !lk) return;
    setVals(Object.fromEntries(d.lines.map((l: any) => {
      const pending = Math.max(0, (l.qty_approved ?? l.qty_requested) - l.qty_fulfilled);
      const std = l.vendor_rates?.[vendor] ?? lk.items.find((i) => i.id === l.item_id)?.std_purchase_rate ?? 0;
      return [l.id, { q: pending ? String(Math.round(pending * 1000) / 1000) : '', r: String(std) }];
    })));
  }, [d, lk]);

  // choosing the vendor brings in their agreed rates and keeps the quantities already typed
  const pickVendor = (v: string) => {
    setVendorId(v);
    setVals((old) => Object.fromEntries((d?.lines ?? []).map((l: any) => {
      const rate = l.vendor_rates?.[v] ?? lk?.items.find((i) => i.id === l.item_id)?.std_purchase_rate ?? 0;
      return [l.id, { q: old[l.id]?.q ?? '', r: String(rate) }];
    })));
  };

  const entered = shown.filter((l) => Number(vals[l.id]?.q) > 0).length;
  useUnsavedWarning(entered > 0 && !busy);
  if (!d) return error ? <ErrorBox>{error}</ErrorBox> : <Spinner />;

  const total = shown.reduce((a: number, l: any) => a + Number(vals[l.id]?.q || 0) * Number(vals[l.id]?.r || 0), 0);

  const save = async () => {
    setErr('');
    if (!vendor) return setErr('Choose the vendor who delivered');
    if (!entered) return setErr('Enter the quantity received for at least one item');
    setBusy(true);
    try {
      const r = await api<{ receipt_no: string }>(`/indents/${id}/receive`, { body: { vendor_id: Number(vendor), receipt_date: day, bill_no: billNo, photos,
        lines: shown.filter((l: any) => Number(vals[l.id]?.q) > 0).map((l: any) => ({ indent_line_id: l.id, qty: Number(vals[l.id].q), rate: Number(vals[l.id].r || 0) })) } });
      toast(`${r.receipt_no} saved. Stock added to the site.`);
      nav(`/indents/${id}`);
    } catch (e: any) {
      setErr(e.message);
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader back={`/indents/${id}`} title="Site GRN" subtitle={`${d.indent_no} · ${d.site_name} · delivered direct by the vendor`} />
      <Card>
        <div className="stack" style={{ gap: '.75rem' }}>
          <ErrorBox>{err}</ErrorBox>
          <div className="entry-head">
            <div className="site">
              <Select value={vendor} aria-label="Vendor" placeholder={vendor ? undefined : 'Vendor who delivered…'} onChange={(e) => pickVendor(e.target.value)} options={vendors.map((v) => ({ value: v.id, label: v.name }))} />
            </div>
            <Seg label="Day" value={day} onChange={setDay} options={[{ value: addDays(today(), -1), label: 'Yesterday' }, { value: today(), label: 'Today' }]} />
            <Input type="date" max={today()} value={day} onChange={(e) => setDay(e.target.value)} aria-label="Receipt date" />
          </div>
          <Field label="Vendor bill / delivery note no."><Input value={billNo} onChange={(e) => setBillNo(e.target.value)} /></Field>
          <PhotoInput value={photos} onChange={setPhotos} />
          <div className="dt-scroll">
            <table className="table">
              <thead><tr><th>Item</th><th className="ta-right">Approved</th><th className="ta-right">Received so far</th><th>Received now</th><th>{milk ? 'Rate per litre (₹)' : 'Rate (₹)'}</th><th className="ta-right">Amount</th></tr></thead>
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
                      <td data-label="Rate"><input className="input" type="number" inputMode="decimal" min="0" step="any" value={v.r} onChange={(e) => up({ r: e.target.value })} aria-label={`${l.item_name} rate`} /></td>
                      <td className="ta-right" data-label="Amount">{money(Number(v.q || 0) * Number(v.r || 0), true)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </Card>
      <div className="action-bar">
        <span className="small grow"><strong>Total {money(total, true)}</strong> <span className="muted">· stock is added to the site and a vendor bill is created</span></span>
        <button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save site GRN'}</button>
      </div>
    </>
  );
}
