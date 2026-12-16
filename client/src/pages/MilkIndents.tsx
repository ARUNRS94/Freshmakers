import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, qs } from '../lib/api';
import { useApi, useQueryState } from '../lib/hooks';
import { addDays, fmtDate, indentStatus, litres, milkTotals, today } from '../lib/format';
import { Badge, Card, ErrorBox, Icon, PageHeader, Tabs, useToast } from '../components/ui';
import { Input } from '../components/Form';
import { Seg } from '../components/QuickEntry';
import { SliceBar } from '../components/Filters';
import { DataTable } from '../components/DataTable';
import { milkListPdf } from '../lib/documents';
import { useAuth } from '../lib/auth';

const APPROVED = ['APPROVED', 'PARTIAL', 'FULFILLED', 'CLOSED'];

/** The vendor on the indent or who delivered, else whoever is mapped to the site */
const vendorOf = (r: any): string => r.vendor_name ?? (r.site_vendors ?? []).map((v: any) => v.name).join(' or ');

export default function MilkIndents() {
  const nav = useNavigate();
  const toast = useToast();
  const { allowed, isRole } = useAuth();
  const approver = isRole('OPS_HEAD');
  const tomorrow = addDays(today(), 1);
  const [f, set] = useQueryState({ status: approver ? 'PENDING' : 'ALL', day: tomorrow });
  const pending = f.status === 'PENDING'; // everything waiting, whatever its date
  // the dashboard links here for a period; choosing a day goes back to one day
  const span = f.from && f.to ? { from: f.from, to: f.to } : null;
  const days = span ? `${fmtDate(span.from)} to ${fmtDate(span.to)}` : fmtDate(f.day);
  const setDay = (day: string) => set({ day, from: undefined, to: undefined });
  const { data, loading, error, reload } = useApi<any[]>(`/milk/indents${qs({ region_id: f.region_id, client_id: f.client_id, site_id: f.site_id, vendor_id: f.vendor_id,
    status: f.status === 'ALL' ? undefined : f.status, ...(pending ? {} : span ?? { from: f.day, to: f.day }) })}`);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const rows = data ?? [];
  const chosen = pending ? rows.filter((r) => picked.has(r.id)) : [];
  const ready = rows.filter((r) => APPROVED.includes(r.status));
  const counted = pending ? rows : rows.filter((r) => !['REJECTED', 'CANCELLED', 'DRAFT'].includes(r.status));

  const pdf = (list: any[]) => milkListPdf(list).catch(() => toast('The PDF could not be created', 'err'));
  const approve = async () => {
    setBusy(true);
    try {
      const ids = chosen.map((r) => r.id);
      await api('/milk/approve', { body: { ids } });
      toast(`${ids.length} milk indent${ids.length > 1 ? 's' : ''} approved`);
      // read them back so the list carries the approver's name and final quantities
      const days = chosen.map((r) => r.required_date).sort();
      const fresh = await api<any[]>(`/milk/indents${qs({ status: 'APPROVED', from: days[0], to: days[days.length - 1] })}`);
      await pdf(fresh.filter((r) => ids.includes(r.id)));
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
      <PageHeader title="Milk indents" subtitle="Daily milk orders from sites, approved by the Ops Head, then delivered by the vendor straight to the site"
        actions={<>
          {!pending && <button className="btn btn-ghost" disabled={!ready.length} title={ready.length ? undefined : 'No approved milk indents for this day'} onClick={() => pdf(ready)}><Icon name="download" size={16} /> Approved list PDF</button>}
          {allowed('milk_indents', 'edit') && allowed('local_purchases', 'edit') && <button className="btn btn-ghost" onClick={() => nav('/milk/local')}><Icon name="store" size={16} /> Buy locally</button>}
          {allowed('milk_indents', 'edit') && <button className="btn" onClick={() => nav('/milk/new')}><Icon name="plus" size={16} /> New milk indent</button>}
        </>} />
      <Tabs value={f.status} onChange={(status) => { setPicked(new Set()); set({ status }); }}
        tabs={[{ value: 'PENDING', label: 'Pending approval' }, { value: 'APPROVED', label: 'Approved' }, { value: 'ALL', label: 'All' }]} />
      <SliceBar values={f} set={set} show={['region', 'client', 'site', 'vendor']} milkOnly extra={!pending && (
        <label className="row gap small">Past day <Input type="date" style={{ width: 160 }} max={addDays(today(), -1)} value={!span && f.day < today() ? f.day : ''} onChange={(e) => setDay(e.target.value || tomorrow)} /></label>
      )} />
      {!pending && (
        <div className="entry-head">
          <span className="muted small">Needed on</span>
          <Seg label="Needed on" value={span ? '' : f.day} onChange={setDay} options={[{ value: today(), label: 'Today' }, { value: tomorrow, label: 'Tomorrow' }]} />
          {(span || f.day < today()) && <span className="small">Showing {days}</span>}
        </div>
      )}
      <ErrorBox>{error}</ErrorBox>
      {counted.length > 0 && (
        <Card title={`Total ${pending ? 'waiting' : `for ${days}`}: ${litres(counted.reduce((a, r) => a + Number(r.total_qty ?? 0), 0))}`}>
          <div className="stats">{milkTotals(counted).map(([name, v]) => <div key={name} className="stat"><span className="muted">{name}</span><strong>{litres(v)}</strong></div>)}</div>
        </Card>
      )}
      <Card pad={false}>
        <DataTable loading={loading} rows={data} exportName="milk-indents" onRowClick={(r) => nav(`/milk/${r.id}`)} empty={pending ? 'No milk indents are waiting for approval' : `No milk indents for ${days}`}
          toolbar={approver && pending && rows.length > 0 && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPicked(chosen.length === rows.length ? new Set() : new Set(rows.map((r) => r.id)))}>{chosen.length === rows.length ? 'Clear selection' : 'Select all'}</button>
          )}
          columns={[
            ...(approver && pending ? [{ key: 'pick', label: 'Approve', value: () => '', render: (r: any) => (
              <label className="check" onClick={(e: React.MouseEvent) => e.stopPropagation()}><input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${r.indent_no}`} /></label>) }] : []),
            { key: 'indent_no', label: 'Indent', primary: true },
            { key: 'site_name', label: 'Site', render: (r) => <span>{r.site_code} - {r.site_name}<br /><span className="muted small">{r.client_name}</span></span> },
            { key: 'vendor_name', label: 'Vendor', value: vendorOf, render: (r) => vendorOf(r) || <span className="muted">On delivery</span> },
            { key: 'lines', label: 'Milk', value: (r) => (r.lines ?? []).map((l: any) => `${l.item_name} ${litres(l.qty)}`).join('; '),
              render: (r) => <span>{(r.lines ?? []).map((l: any) => <span key={l.item_id} style={{ display: 'block' }}>{l.item_name} <strong>{litres(l.qty)}</strong></span>)}</span> },
            { key: 'total_qty', label: 'Total', align: 'right', render: (r) => litres(r.total_qty) },
            { key: 'required_date', label: 'Needed on', render: (r) => fmtDate(r.required_date) },
            { key: 'status', label: 'Status', value: (r) => indentStatus(r.status), render: (r) => <Badge>{indentStatus(r.status)}</Badge> },
            { key: 'approved_by_name', label: 'Approved by', render: (r) => r.approved_by_name ?? <span className="muted">—</span> },
          ]} />
      </Card>
      {approver && pending && rows.length > 0 && (
        <div className="action-bar">
          <span className="muted small grow">{chosen.length ? `${chosen.length} selected · ${litres(chosen.reduce((a, r) => a + Number(r.total_qty), 0))}` : 'Tick the indents to approve. Open one to change its quantities.'}</span>
          <button className="btn" disabled={busy || !chosen.length} onClick={approve}>{busy ? 'Approving…' : 'Approve and download PDF'}</button>
        </div>
      )}
    </>
  );
}
