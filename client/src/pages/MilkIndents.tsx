import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, qs } from '../lib/api';
import { useApi, useLookups, useQueryState } from '../lib/hooks';
import { addDays, fmtDate, fmtDateAt, indentStatus, litres, milkDays, milkTotals, today } from '../lib/format';
import { Badge, Card, ErrorBox, Icon, PageHeader, Tabs, useToast } from '../components/ui';
import { Input } from '../components/Form';
import { Seg } from '../components/QuickEntry';
import { SliceBar } from '../components/Filters';
import { DataTable } from '../components/DataTable';
import { milkByVendor, milkListPdf, type VendorMilk } from '../lib/documents';
import { useAuth } from '../lib/auth';

const APPROVED = ['APPROVED', 'PARTIAL', 'FULFILLED', 'CLOSED'];

/** The vendor on the indent or who delivered, else whoever is mapped to the site */
const vendorOf = (r: any): string => r.vendor_name ?? (r.site_vendors ?? []).map((v: any) => v.name).join(' or ');

export default function MilkIndents() {
  const nav = useNavigate();
  const toast = useToast();
  const { allowed, isRole, user } = useAuth();
  /** A milk indent waits for the person its raiser reports to, else any Ops Head; an admin can always decide */
  const canDecide = (r: any) => user?.role === 'ADMIN' || (r.approver_id ? r.approver_id === user?.id : user?.role === r.current_stage);
  const tomorrow = addDays(today(), 1);
  const [f, set] = useQueryState({ status: isRole('OPS_HEAD') ? 'PENDING' : 'ALL', day: tomorrow });
  const pending = f.status === 'PENDING'; // everything waiting, whatever its date
  // the dashboard links here for a period; choosing a day goes back to one day
  const span = f.from && f.to ? { from: f.from, to: f.to } : null;
  const days = span ? `${fmtDate(span.from)} to ${fmtDate(span.to)}` : fmtDate(f.day);
  const setDay = (day: string) => set({ day, from: undefined, to: undefined });
  const { data, loading, error, reload } = useApi<any[]>(`/milk/indents${qs({ region_id: f.region_id, client_id: f.client_id, site_id: f.site_id, vendor_id: f.vendor_id,
    status: f.status === 'ALL' ? undefined : f.status, mine: pending && f.mine === 'true' ? 'true' : undefined, ...(pending ? {} : span ?? { from: f.day, to: f.day }) })}`);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const rows = data ?? [];
  const mine = pending ? rows.filter(canDecide) : [];
  const approver = mine.length > 0;
  const chosen = mine.filter((r) => picked.has(r.id));
  const ready = rows.filter((r) => APPROVED.includes(r.status));
  const counted = pending ? rows : rows.filter((r) => !['REJECTED', 'CANCELLED', 'DRAFT'].includes(r.status));

  const lk = useLookups();
  const ofVendor = (g: VendorMilk) => !f.vendor_id || g.ids.includes(Number(f.vendor_id)) || (!g.ids.length && !!g.name);
  // milk bought at a shop is not ordered from anyone, so there is no list to send
  const byVendor = milkByVendor(ready.filter((r) => r.vendor_type !== 'LOCAL_MARKET'), lk?.vendors ?? []).filter(ofVendor);

  const pdf = (list: any[], file?: string) => milkListPdf(list, file).catch(() => toast('The PDF could not be created', 'err'));
  const dayName = span ? `${span.from}-to-${span.to}` : f.day;
  const vendorPdf = (g: VendorMilk) => pdf(g.rows, `Milk-${g.name || 'no-vendor'}-${dayName}`);
  /** What the tab and filters show; with a vendor chosen, only the milk that vendor supplies */
  const shownPdf = () => pdf(f.vendor_id ? milkByVendor(counted, lk?.vendors ?? []).filter(ofVendor).flatMap((g) => g.rows) : counted,
    `Milk-indents-${pending ? 'pending' : dayName}`);
  const approve = async () => {
    setBusy(true);
    try {
      const ids = chosen.map((r) => r.id);
      await api('/milk/approve', { body: { ids } });
      toast(`${ids.length} milk indent${ids.length > 1 ? 's' : ''} approved. The list for each vendor is under Approved.`);
      setPicked(new Set());
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
      reload();
    }
  };
  const toggle = (id: number) => setPicked((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });

  return (
    <>
      <PageHeader title="Milk indents" subtitle="Daily milk orders from sites, approved by the person the raiser reports to, then delivered by the vendor straight to the site"
        actions={<>
          {allowed('buy_locally', 'edit') && <button className="btn btn-ghost" onClick={() => nav('/milk/local')}><Icon name="store" size={16} /> Buy locally</button>}
          {allowed('milk_indents', 'edit') && <button className="btn" onClick={() => nav('/milk/new')}><Icon name="plus" size={16} /> New milk indent</button>}
        </>} />
      <Tabs value={f.status} onChange={(status) => { setPicked(new Set()); set({ status }); }}
        tabs={[{ value: 'PENDING', label: 'Pending approval' }, { value: 'APPROVED', label: 'Approved' }, { value: 'ALL', label: 'All' }]} />
      {pending && f.mine === 'true' && <div className="alert-box info small row gap">Showing only the milk indents sent to you. <button type="button" className="btn btn-ghost btn-sm" onClick={() => set({ mine: undefined })}>Show all waiting</button></div>}
      <SliceBar values={f} set={set} show={['region', 'client', 'site', 'vendor']} milkOnly extra={<>
        {!pending && <label className="row gap small">Past day <Input type="date" style={{ width: 160 }} max={addDays(today(), -1)} value={!span && f.day < today() ? f.day : ''} onChange={(e) => setDay(e.target.value || tomorrow)} /></label>}
        <button type="button" className="btn btn-ghost btn-sm" disabled={loading || !lk || !counted.length} onClick={shownPdf}><Icon name="download" size={15} /> Download PDF</button>
      </>} />
      {!pending && (
        <div className="entry-head">
          <span className="muted small">Needed on</span>
          <Seg label="Needed on" value={span ? '' : f.day} onChange={setDay} options={[{ value: today(), label: 'Today' }, { value: tomorrow, label: 'Tomorrow' }]} />
          <select className="input" style={{ width: 'auto' }} aria-label="Later day" value={!span && f.day > tomorrow ? f.day : ''} onChange={(e) => setDay(e.target.value || tomorrow)}>
            <option value="">Later day…</option>
            {milkDays(2).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          {(span || f.day < today() || f.day > tomorrow) && <span className="small">Showing {days}</span>}
        </div>
      )}
      <ErrorBox>{error}</ErrorBox>
      {counted.length > 0 && (
        <Card title={`Total ${pending ? 'waiting' : `for ${days}`}: ${litres(counted.reduce((a, r) => a + Number(r.total_qty ?? 0), 0))}`}>
          <div className="stats">{milkTotals(counted).map(([name, v]) => <div key={name} className="stat"><span className="muted">{name}</span><strong>{litres(v)}</strong></div>)}</div>
        </Card>
      )}
      {!pending && lk && byVendor.length > 0 && (
        <Card title="Approved list by vendor">
          <ul className="vendor-lists">
            {byVendor.map((g) => {
              const sites = new Set(g.rows.map((r) => r.site_id)).size;
              return (
                <li key={g.name}>
                  <div><strong>{g.name || 'No vendor mapped'}</strong><br /><span className="muted small">{sites} {sites === 1 ? 'site' : 'sites'} · {litres(g.rows.reduce((a, r) => a + r.total_qty, 0))}</span></div>
                  <button type="button" className="btn btn-ghost btn-sm" aria-label={`Download PDF for ${g.name || 'no vendor'}`} onClick={() => vendorPdf(g)}><Icon name="download" size={15} /> PDF</button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      <Card pad={false}>
        <DataTable loading={loading} rows={data} exportName="milk-indents" onRowClick={(r) => nav(`/milk/${r.id}`)} empty={pending ? 'No milk indents are waiting for approval' : `No milk indents for ${days}`}
          toolbar={approver && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPicked(chosen.length === mine.length ? new Set() : new Set(mine.map((r) => r.id)))}>{chosen.length === mine.length ? 'Clear selection' : 'Select all'}</button>
          )}
          columns={[
            ...(approver ? [{ key: 'pick', label: 'Approve', value: () => '', render: (r: any) => (canDecide(r)
              ? <label className="check" onClick={(e: React.MouseEvent) => e.stopPropagation()}><input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${r.indent_no}`} /></label>
              : <span className="muted small">Not yours</span>) }] : []),
            { key: 'indent_no', label: 'Indent', primary: true },
            { key: 'site_name', label: 'Site', render: (r) => <span>{r.site_code} - {r.site_name}<br /><span className="muted small">{r.client_name}</span></span> },
            { key: 'supervisor_name', label: 'Supervisor', render: (r) => r.supervisor_name ?? <span className="muted">—</span> },
            { key: 'vendor_name', label: 'Vendor', value: vendorOf, render: (r) => vendorOf(r) || <span className="muted">On delivery</span> },
            { key: 'lines', label: 'Milk', value: (r) => (r.lines ?? []).map((l: any) => `${l.item_name} ${litres(l.qty)}`).join('; '),
              render: (r) => <span>{(r.lines ?? []).map((l: any) => <span key={l.item_id} style={{ display: 'block' }}>{l.item_name} <strong>{litres(l.qty)}</strong></span>)}</span> },
            { key: 'total_qty', label: 'Total', align: 'right', render: (r) => litres(r.total_qty) },
            { key: 'required_date', label: 'Needed on', render: (r) => fmtDate(r.required_date) },
            { key: 'created_by_name', label: 'Applied by' },
            { key: 'applied_at', label: 'Applied at', render: (r) => (r.applied_at ? fmtDateAt(r.applied_at.slice(0, 10), r.applied_at.slice(11)) : '—') },
            { key: 'status', label: 'Status', value: (r) => indentStatus(r.status), render: (r) => <Badge>{indentStatus(r.status)}</Badge> },
            ...(pending ? [{ key: 'approver_name', label: 'Waiting for', value: (r: any) => r.approver_name ?? 'Any Ops Head', render: (r: any) => r.approver_name ?? <span className="muted">Any Ops Head</span> }]
              : [{ key: 'approved_by_name', label: 'Approved by', render: (r: any) => r.approved_by_name ?? <span className="muted">—</span> }]),
          ]} />
      </Card>
      {approver && (
        <div className="action-bar">
          <span className="muted small grow">{chosen.length ? `${chosen.length} selected · ${litres(chosen.reduce((a, r) => a + Number(r.total_qty), 0))}` : 'Tick the indents to approve. Open one to change its quantities.'}</span>
          <button className="btn" disabled={busy || !chosen.length} onClick={approve}>{busy ? 'Approving…' : 'Approve'}</button>
        </div>
      )}
    </>
  );
}
