import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import { fmtDate, fmtDateAt, fmtDateTime, indentStatus, litres, qty as plainQty, ROLE_LABEL } from '../lib/format';
import { Badge, Card, ErrorBox, PageHeader, Spinner, Stat, useToast } from '../components/ui';
import { Modal } from '../components/Form';
import { useAuth } from '../lib/auth';
import { milkListPdf, siteGrnPdf } from '../lib/documents';
import { LitreInput } from '../components/LitreInput';
import { PhotoButton } from '../components/GrnPhotos';
import { EditGrn, EditIndent } from '../components/AdminEdit';

export default function IndentDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { pathname } = useLocation();
  const toast = useToast();
  const { user, isRole } = useAuth();
  const { data: d, loading, error, reload } = useApi<any>(`/indents/${id}`);
  const [approved, setApproved] = useState<Record<number, string>>({});
  const [dialog, setDialog] = useState<null | 'reject' | 'send-back' | 'cancel' | 'close'>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [editing, setEditing] = useState(false);
  const [editGrn, setEditGrn] = useState<number | null>(null);

  if (loading && !d) return <Spinner />;
  if (!d) return <ErrorBox>{error}</ErrorBox>;
  // milk opens under its own page, whichever link led here
  const base = d.kind === 'MILK' ? '/milk' : '/indents';
  if (!pathname.startsWith(`${base}/`)) return <Navigate to={`${base}/${id}`} replace />;

  const act = async (action: string, body: any = {}) => {
    setBusy(true);
    setErr('');
    try {
      await api(`/indents/${id}/${action}`, { body });
      toast(`Indent ${action.replace('-', ' ')}${action.endsWith('e') ? 'd' : 'ed'}`);
      setDialog(null);
      setComment('');
      reload();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const milk = d.kind === 'MILK';
  const local: boolean = d.bought_locally;
  const admin = user?.role === 'ADMIN';
  const qty = (v: unknown, uom?: string) => (milk && v !== null && v !== undefined ? litres(v) : plainQty(v, uom));
  const milkPdf = () => milkListPdf([{ ...d, approved_by_name: d.approvals.filter((a: any) => a.action === 'APPROVE').pop()?.user_name,
    lines: d.lines.map((l: any) => ({ ...l, qty: l.qty_approved ?? l.qty_requested })), total_qty: d.lines.reduce((a: number, l: any) => a + Number(l.qty_approved ?? l.qty_requested), 0) }]);
  const stages: string[] = d.chain;
  const doneStages = new Set(d.approvals.filter((a: any) => a.action === 'APPROVE').map((a: any) => a.stage));
  const isOpen = ['APPROVED', 'PARTIAL'].includes(d.status);
  const canCancel = ['DRAFT', 'PENDING', 'APPROVED'].includes(d.status) && (d.created_by === user?.id || isRole('SUPERVISOR', 'OPS_HEAD', 'CBO', 'SCM'));

  return (
    <>
      <PageHeader back={milk ? `/milk?status=ALL&day=${d.required_date}` : base} title={<>{d.indent_no} <Badge>{indentStatus(d.status)}</Badge> <Badge tone={d.route === 'DIRECT' ? 'teal' : 'blue'}>{local ? 'Bought locally' : d.route === 'DIRECT' ? 'Direct from vendor' : 'Via warehouse'}</Badge></>} subtitle={`${d.site_name} · ${d.client_name}`}
        actions={<>
          {d.status === 'DRAFT' && <Link className="btn btn-ghost" to={`${base}/${id}/edit`}>Edit</Link>}
          {admin && d.status !== 'DRAFT' && <button className="btn btn-ghost" onClick={() => setEditing(true)}>Edit</button>}
          {d.status === 'DRAFT' && <button className="btn" disabled={busy} onClick={() => act('submit')}>Submit</button>}
          {milk && ['APPROVED', 'PARTIAL', 'FULFILLED', 'CLOSED'].includes(d.status) && <button className="btn btn-ghost" onClick={milkPdf}>PDF</button>}
          {d.permissions.canReceive && <button className="btn" onClick={() => nav(`${base}/${id}/receive`)}>Record site GRN</button>}
          {d.permissions.canFulfil && <>
            <button className="btn" onClick={() => nav(`/dispatches/new?indent_id=${id}`)}>Create DC</button>
            <button className="btn btn-ghost" onClick={() => nav(`/local-purchases/against-indent?indent_id=${id}&site_id=${d.site_id}`)}>Local purchase</button>
            <button className="btn btn-ghost" onClick={() => nav(`/purchase-orders/new?indent_id=${id}&site_id=${d.site_id}`)}>Direct PO to site</button>
          </>}
        </>} />
      <ErrorBox>{err}</ErrorBox>

      <Card>
        <div className="stats">
          <Stat label="Required by">{fmtDate(d.required_date)}</Stat>
          <Stat label="Raised">{fmtDate(d.indent_date)} · {d.created_by_name}</Stat>
          {milk ? <Stat label="Vendor">{d.vendor_name ?? ([...new Set((d.site_receipts ?? []).map((r: any) => r.vendor_name))].join(', ') || (d.site_vendors ?? []).map((v: any) => v.name).join(' or ') || 'Chosen on delivery')}</Stat> : <Stat label="Priority"><Badge>{d.priority}</Badge></Stat>}
          <Stat label="Awaiting">{d.current_stage ? d.approver_name ?? ROLE_LABEL[d.current_stage] : isOpen ? (local ? 'Site GRN' : milk ? 'Delivery (site GRN)' : 'Supply Chain (fulfilment)') : '—'}</Stat>
        </div>
        <div className="chain" style={{ marginTop: '1rem' }}>
          {stages.map((s, i) => (
            <span key={s} className="row" style={{ gap: '.25rem' }}>
              {i > 0 && <span className="arrow">›</span>}
              <span className={`step ${doneStages.has(s) || (milk && d.approvals.some((a: any) => a.action === 'APPROVE')) ? 'done' : d.current_stage === s || (milk && d.status === 'PENDING') ? 'current' : ''}`}>{milk && d.approver_name ? d.approver_name : ROLE_LABEL[s]}</span>
            </span>
          ))}
          {stages.length > 0 && <span className="arrow">›</span>}
          <span className={`step ${['FULFILLED', 'CLOSED'].includes(d.status) ? 'done' : isOpen ? 'current' : ''}`}>{milk || local ? 'Site GRN' : 'SCM fulfilment'}</span>
        </div>
        {d.notes && <p className="muted" style={{ marginTop: '.75rem' }}>{d.notes}</p>}
      </Card>

      <Card title="Items" pad={false}>
        <div className="dt-scroll">
          <table className="table">
            <thead>
              <tr><th>Item</th><th className="ta-right">Requested</th><th className="ta-right">Approved</th><th className="ta-right">Fulfilled</th>
                <th className="ta-right">Site stock</th>{!milk && !local && <th className="ta-right">Warehouse stock</th>}</tr>
            </thead>
            <tbody>
              {d.lines.map((l: any) => {
                const need = l.qty_approved ?? l.qty_requested;
                return (
                  <tr key={l.id}>
                    <td className="td-primary" data-label="Item">{l.item_name} <Badge>{l.category}</Badge></td>
                    <td className="ta-right" data-label="Requested">{qty(l.qty_requested, l.uom)}</td>
                    <td className="ta-right" data-label="Approved">
                      {d.permissions.canApprove && milk ? (
                        <LitreInput label={`Approve ${l.item_name}`} value={approved[l.id] ?? String(need)} onChange={(v) => setApproved({ ...approved, [l.id]: v })} />
                      ) : d.permissions.canApprove ? (
                        <input className="input" style={{ maxWidth: 110 }} type="number" min="0" step="any" inputMode="decimal" aria-label={`Approve ${l.item_name}`}
                          value={approved[l.id] ?? String(need)} onChange={(e) => setApproved({ ...approved, [l.id]: e.target.value })} />
                      ) : qty(l.qty_approved ?? (['DRAFT', 'PENDING', 'REJECTED', 'CANCELLED'].includes(d.status) ? null : l.qty_requested), l.uom)}
                    </td>
                    <td className="ta-right" data-label="Fulfilled"><span className={l.qty_fulfilled >= need ? 'text-green' : ''}>{qty(l.qty_fulfilled, l.uom)}</span></td>
                    <td className="ta-right" data-label="Site stock">{qty(l.site_stock, l.uom)}</td>
                    {!milk && !local && <td className={`ta-right ${l.wh_stock < need ? 'text-red' : ''}`} data-label="Warehouse stock">{l.category === 'STORE' ? 'Local buy' : qty(l.wh_stock, l.uom)}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {d.permissions.canApprove && (
          <div className="card-body row gap" style={{ justifyContent: 'flex-end', borderTop: '1px solid var(--border)' }}>
            <span className="muted small grow">You can reduce approved quantities before approving.</span>
            <button className="btn btn-ghost" onClick={() => setDialog('send-back')}>Send back</button>
            <button className="btn btn-danger" onClick={() => setDialog('reject')}>Reject</button>
            <button className="btn" disabled={busy} onClick={() => act('approve', { lines: Object.entries(approved).map(([lid, v]) => ({ id: Number(lid), qty_approved: v })) })}>
              {d.approver_name ? 'Approve' : `Approve as ${ROLE_LABEL[d.current_stage]}`}
            </button>
          </div>
        )}
      </Card>

      <div className="grid grid-2">
        <Card title="Approval history">
          <ul className="timeline">
            {d.approvals.map((a: any) => (
              <li key={a.id}>
                <span className={`tl-dot ${a.action === 'REJECT' || a.action === 'CANCEL' ? 'red' : ''}`} />
                <div>
                  <strong>{a.action === 'EDIT' ? 'Edited' : a.action.replace('_', ' ').toLowerCase().replace(/^./, (c: string) => c.toUpperCase())}</strong> by {a.user_name} <span className="muted">({ROLE_LABEL[a.stage] ?? a.stage})</span>
                  <div className="muted small">{fmtDateTime(a.acted_at)}{a.comment && ` · “${a.comment}”`}</div>
                </div>
              </li>
            ))}
            {!d.approvals.length && <li className="muted">Not submitted yet</li>}
          </ul>
        </Card>
        <Card title="Fulfilment documents">
          <ul className="timeline">
            {d.dispatches.map((x: any) => <li key={`d${x.id}`}><span className="tl-dot" /><div><Link to={`/dispatches/${x.id}`}>{x.dispatch_no}</Link> dispatch · {fmtDate(x.dispatch_date)} <Badge>{x.status}</Badge></div></li>)}
            {d.local_purchases.map((x: any) => <li key={`l${x.id}`}><span className="tl-dot" /><div>{x.lp_no} bought from {x.vendor_name} · {fmtDateAt(x.purchase_date, x.purchase_time)} <PhotoButton base={`/local-purchases/${x.id}`} ids={x.photos} /></div></li>)}
            {d.purchase_orders.map((x: any) => <li key={`p${x.id}`}><span className="tl-dot" /><div><Link to={`/purchase-orders/${x.id}`}>{x.po_no}</Link> PO · {fmtDate(x.po_date)} <Badge>{x.status}</Badge></div></li>)}
            {!d.dispatches.length && !d.local_purchases.length && !d.purchase_orders.length && <li className="muted">{d.site_receipts?.length ? 'Received on the site GRN below' : 'Nothing fulfilled yet'}</li>}
          </ul>
          <div className="row gap" style={{ marginTop: '1rem' }}>
            {canCancel && <button className="btn btn-ghost btn-sm" onClick={() => setDialog('cancel')}>Cancel indent</button>}
            {['APPROVED', 'PARTIAL', 'FULFILLED'].includes(d.status) && isRole('SCM', 'OPS_HEAD') && <button className="btn btn-ghost btn-sm" onClick={() => setDialog('close')}>Close indent</button>}
          </div>
        </Card>
      </div>

      {d.site_receipts?.length > 0 && (
        <Card title={local ? 'Site GRNs' : 'Site GRNs (direct from vendor)'} pad={false}>
          <div className="dt-scroll">
            <table className="table">
              <thead><tr><th>GRN</th><th>Received</th><th>Vendor</th><th>Remarks</th><th /></tr></thead>
              <tbody>
                {d.site_receipts.map((r: any) => (
                  <tr key={r.id}>
                    <td className="td-primary" data-label="GRN">{r.receipt_no}</td>
                    <td data-label="Received">{fmtDateAt(r.receipt_date, r.receipt_time)}</td>
                    <td data-label="Vendor">{r.vendor_name}</td>
                    <td data-label="Remarks" style={{ whiteSpace: 'pre-wrap' }}>{r.notes ?? <span className="muted">—</span>}</td>
                    <td><PhotoButton base={`/site-receipts/${r.id}`} ids={r.photos} /> <button className="btn btn-ghost btn-sm" onClick={() => api(`/site-receipts/${r.id}`).then(siteGrnPdf)}>PDF</button>
                      {admin && <> <button className="btn btn-ghost btn-sm" onClick={() => setEditGrn(r.id)}>Edit</button></>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {admin && <EditIndent d={d} open={editing} onClose={() => setEditing(false)} onSaved={reload} />}
      {admin && <EditGrn id={editGrn} milk={milk} open={editGrn !== null} onClose={() => setEditGrn(null)} onSaved={reload} />}
      <Modal open={!!dialog} onClose={() => setDialog(null)} title={{ reject: 'Reject indent', 'send-back': 'Send back for changes', cancel: 'Cancel indent', close: 'Close indent' }[dialog ?? 'reject']}
        footer={<>
          <button className="btn btn-ghost" onClick={() => setDialog(null)}>Back</button>
          <button className={`btn ${dialog === 'reject' || dialog === 'cancel' ? 'btn-danger' : ''}`} disabled={busy || (dialog === 'reject' && !comment)} onClick={() => act(dialog!, { comment })}>Confirm</button>
        </>}>
        <ErrorBox>{err}</ErrorBox>
        <label className="field">
          <span className="field-label">{dialog === 'reject' ? 'Reason (required)' : 'Comment'}</span>
          <textarea className="input" value={comment} onChange={(e) => setComment(e.target.value)} />
        </label>
        {dialog === 'close' && <p className="muted small">Closing marks any unfulfilled quantity as not required.</p>}
      </Modal>
    </>
  );
}
