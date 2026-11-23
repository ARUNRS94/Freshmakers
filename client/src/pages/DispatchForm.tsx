import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, qs } from '../lib/api';
import { useApi, useLookups, useUnsavedWarning } from '../lib/hooks';
import { fmtDate, qty, today } from '../lib/format';
import { Card, ErrorBox, PageHeader, Spinner, useToast } from '../components/ui';
import { Field, Input, Select } from '../components/Form';
import { SearchSelect } from '../components/SearchSelect';

/** A delivery challan from the warehouse against an approved indent. Partial quantities are fine; the rest stays open on the indent. */
export default function DispatchForm() {
  const [sp] = useSearchParams();
  const lk = useLookups();
  const nav = useNavigate();
  const toast = useToast();
  const [indentId, setIndentId] = useState(sp.get('indent_id') ?? '');
  const [whPicked, setWhPicked] = useState('');
  const [date, setDate] = useState(today());
  const [vehicle, setVehicle] = useState('');
  const [driver, setDriver] = useState('');
  const [send, setSend] = useState<Record<number, string>>({});
  const [stock, setStock] = useState<Record<number, any>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const open = useApi<any[]>('/indents?status=TO_FULFIL&route=WAREHOUSE');
  const ind = useApi<any>(indentId ? `/indents/${indentId}` : null);
  const whId = whPicked || String(lk?.warehouses[0]?.id ?? '');

  useEffect(() => {
    if (!whId) return;
    api<any[]>(`/stock${qs({ location: 'warehouse', warehouse_id: whId })}`).then((r) => setStock(Object.fromEntries(r.map((x) => [x.item_id, x])))).catch(() => setStock({}));
  }, [whId]);

  // start with everything still to send; the user can lower it to send part now
  useEffect(() => {
    if (!ind.data) return;
    setSend(Object.fromEntries(ind.data.lines.map((l: any) => {
      const rem = Math.max(0, (l.qty_approved ?? l.qty_requested) - l.qty_fulfilled);
      return [l.id, rem ? String(Math.round(rem * 1000) / 1000) : ''];
    })));
  }, [ind.data]);

  const lines = ind.data?.lines ?? [];
  const count = lines.filter((l: any) => Number(send[l.id]) > 0).length;
  useUnsavedWarning(count > 0 && !busy);

  const save = async () => {
    setErr('');
    if (!indentId) return setErr('Choose an approved indent');
    if (!count) return setErr('Enter a quantity to send for at least one item');
    setBusy(true);
    try {
      const r = await api<{ id: number; dispatch_no: string }>('/dispatches', { body: { warehouse_id: Number(whId), indent_id: Number(indentId), dispatch_date: date,
        vehicle_no: vehicle, driver_name: driver,
        lines: lines.filter((l: any) => Number(send[l.id]) > 0).map((l: any) => ({ indent_line_id: l.id, item_id: l.item_id, qty_dispatched: Number(send[l.id]) })) } });
      toast(`${r.dispatch_no} created and sent to the SCM Manager for approval`);
      nav(`/dispatches/${r.id}`);
    } catch (e: any) {
      setErr(e.message);
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const indentOptions = (open.data ?? []).map((x) => ({ value: x.id, label: `${x.indent_no} · ${x.site_name} · needed ${fmtDate(x.required_date)}` }));
  return (
    <>
      <PageHeader title="New delivery challan" subtitle="Send stock from the warehouse against an approved indent. The SCM Manager approves it before it leaves." back="/dispatches" />
      <Card>
        <div className="stack">
          <ErrorBox>{err}</ErrorBox>
          <div className="form-grid">
            <Field label="Indent" required hint={open.data && !open.data.length ? 'No approved warehouse indents are waiting' : undefined} className="span-2">
              <SearchSelect value={indentId} options={indentOptions} required label="Indent" onChange={setIndentId} />
            </Field>
            <Field label="From warehouse" required>
              <Select value={whId} onChange={(e) => setWhPicked(e.target.value)} options={(lk?.warehouses ?? []).map((w) => ({ value: w.id, label: w.name }))} />
            </Field>
            <Field label="DC date"><Input type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label="Vehicle no."><Input value={vehicle} onChange={(e) => setVehicle(e.target.value)} /></Field>
            <Field label="Driver"><Input value={driver} onChange={(e) => setDriver(e.target.value)} /></Field>
          </div>
          {indentId && !ind.data && <Spinner />}
          {ind.data && (
            <>
              <p className="muted small">Deliver to <strong>{ind.data.site_name}</strong> ({ind.data.client_name}). Send part now if stock is short; the rest stays open on the indent.</p>
              <div className="dt-scroll">
                <table className="table">
                  <thead><tr><th>Item</th><th className="ta-right">Approved</th><th className="ta-right">Already sent</th><th className="ta-right">Still to send</th><th className="ta-right">Warehouse stock</th><th>Send now</th></tr></thead>
                  <tbody>
                    {lines.map((l: any) => {
                      const rem = Math.max(0, (l.qty_approved ?? l.qty_requested) - l.qty_fulfilled);
                      const have = Number(stock[l.item_id]?.qty ?? 0);
                      const want = Number(send[l.id] || 0);
                      return (
                        <tr key={l.id} className={want > have + 1e-9 || want > rem + 1e-9 ? 'row-danger' : ''}>
                          <td className="td-primary" data-label="Item">{l.item_name}</td>
                          <td className="ta-right" data-label="Approved">{qty(l.qty_approved ?? l.qty_requested, l.uom)}</td>
                          <td className="ta-right" data-label="Already sent">{qty(l.qty_fulfilled, l.uom)}</td>
                          <td className="ta-right" data-label="Still to send">{qty(rem, l.uom)}</td>
                          <td className={`ta-right ${have < want ? 'text-red' : ''}`} data-label="Warehouse stock">{qty(have, l.uom)}</td>
                          <td data-label="Send now"><input className="input" style={{ maxWidth: 130 }} type="number" min="0" max={rem} step="any" inputMode="decimal" disabled={!rem}
                            value={send[l.id] ?? ''} onChange={(e) => setSend({ ...send, [l.id]: e.target.value })} aria-label={`${l.item_name} send now`} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </Card>
      <div className="action-bar">
        <span className="muted small grow">{count} {count === 1 ? 'item' : 'items'} on this DC · stock leaves the warehouse when the SCM Manager approves</span>
        <button className="btn" disabled={busy || !ind.data} onClick={save}>{busy ? 'Saving…' : 'Create DC'}</button>
      </div>
    </>
  );
}
