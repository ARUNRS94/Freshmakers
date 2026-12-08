import { useState } from 'react';
import { siteLabel } from '../lib/format';
import { api } from '../lib/api';
import { useApi, useLookups, useQueryState } from '../lib/hooks';
import { fmtDate, today } from '../lib/format';
import { Badge, Card, ErrorBox, Icon, PageHeader, Tabs, useToast } from '../components/ui';
import { Field, Input, Modal } from '../components/Form';
import { DataTable } from '../components/DataTable';
import { LineItems, emptyLine, validLines, type Line } from '../components/LineItems';
import { useAuth } from '../lib/auth';

/** Site to site, or site to warehouse. A supervisor submits; stock moves when the SCM Manager approves. */
export default function Transfers() {
  const { allowed } = useAuth();
  const toast = useToast();
  const canApprove = allowed('transfer_approve', 'edit');
  const [f, set] = useQueryState({ status: canApprove ? 'PENDING' : 'ALL' });
  const [open, setOpen] = useState(false);
  const { data, loading, reload } = useApi<any[]>(`/transfers${f.status === 'ALL' ? '' : `?status=${f.status}`}`);

  const decide = async (t: any, action: 'approve' | 'reject') => {
    const reason = action === 'reject' ? prompt(`Reason for rejecting ${t.transfer_no}?`) : '';
    if (action === 'reject' && !reason) return;
    try {
      await api(`/transfers/${t.id}/${action}`, { body: { reason } });
      toast(action === 'approve' ? `${t.transfer_no} approved. Stock moved.` : `${t.transfer_no} rejected`);
      reload();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };

  return (
    <>
      <PageHeader title="Stock transfers" subtitle="Move stock from a site to another site or back to a warehouse. The SCM Manager approves before stock moves."
        actions={allowed('transfers', 'edit') && <button className="btn" onClick={() => setOpen(true)}><Icon name="plus" size={16} /> New transfer</button>} />
      <Tabs value={f.status} onChange={(s) => set({ status: s })} tabs={[{ value: 'PENDING', label: 'Awaiting approval' }, { value: 'APPROVED', label: 'Approved' },
        { value: 'REJECTED', label: 'Rejected' }, { value: 'ALL', label: 'All' }]} />
      <Card pad={false}>
        <DataTable loading={loading} rows={data} exportName="transfers" empty="No transfers here" columns={[
          { key: 'transfer_no', label: 'No.', primary: true },
          { key: 'transfer_date', label: 'Date', render: (r) => fmtDate(r.transfer_date) },
          { key: 'from_name', label: 'From' },
          { key: 'to_name', label: 'To' },
          { key: 'lines', label: 'Items', value: (r) => (r.lines ?? []).map((l: any) => `${l.item_name} ${l.qty} ${l.uom}`).join(', ') },
          { key: 'status', label: 'Status', render: (r) => <span><Badge>{r.status}</Badge>{r.reject_reason && <span className="muted small"> {r.reject_reason}</span>}</span> },
          { key: 'created_by_name', label: 'Submitted by', hideMobile: true },
          ...(canApprove ? [{ key: 'act', label: '', value: () => '', render: (r: any) => r.status === 'PENDING' && (
            <div className="row gap">
              <button className="btn btn-sm" onClick={() => decide(r, 'approve')}>Approve</button>
              <button className="btn btn-ghost btn-sm" onClick={() => decide(r, 'reject')}>Reject</button>
            </div>) }] : []),
        ]} />
      </Card>
      {open && <TransferForm onClose={() => setOpen(false)} onSaved={reload} />}
    </>
  );
}

function TransferForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const lk = useLookups();
  const toast = useToast();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [date, setDate] = useState(today());
  const [lines, setLines] = useState<Line[]>([emptyLine()]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setErr('');
    if (!from || !to) return setErr('Choose where the stock comes from and where it goes');
    const ls = validLines(lines);
    if (!ls.length) return setErr('Add at least one item');
    setBusy(true);
    try {
      const dest = to.startsWith('w') ? { to_warehouse_id: Number(to.slice(1)) } : { to_site_id: Number(to.slice(1)) };
      await api('/transfers', { body: { from_site_id: Number(from), ...dest, transfer_date: date, lines: ls.map((l) => ({ item_id: Number(l.item_id), qty: Number(l.qty) })) } });
      toast('Transfer submitted for SCM Manager approval');
      onSaved();
      onClose();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="New stock transfer" wide
      footer={<><button className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy} onClick={save}>{busy ? 'Submitting…' : 'Submit for approval'}</button></>}>
      <ErrorBox>{err}</ErrorBox>
      <div className="form-grid">
        <Field label="From site" required>
          <select className="input" value={from} onChange={(e) => setFrom(e.target.value)}>
            <option value="">Select…</option>
            {lk?.sites.map((s) => <option key={s.id} value={s.id}>{siteLabel(s)}</option>)}
          </select>
        </Field>
        <Field label="To" required>
          <select className="input" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Select…</option>
            <optgroup label="Sites">{lk?.sites.filter((s) => String(s.id) !== from).map((s) => <option key={s.id} value={`s${s.id}`}>{siteLabel(s)}</option>)}</optgroup>
            <optgroup label="Back to warehouse">{lk?.warehouses.map((w) => <option key={w.id} value={`w${w.id}`}>{w.name}</option>)}</optgroup>
          </select>
        </Field>
        <Field label="Date"><Input type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
      <LineItems lines={lines} onChange={setLines} />
    </Modal>
  );
}
