import { useEffect, useState } from 'react';
import { api, qs } from '../lib/api';
import { useApi, useQueryState, useSite, useUnsavedWarning } from '../lib/hooks';
import { addDays, ATT_LABEL, fmtDate, money, num, today } from '../lib/format';
import { Card, ErrorBox, PageHeader, Spinner, Tabs, useToast } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { SliceBar } from '../components/Filters';
import { SearchBox, Seg, SiteSelect } from '../components/QuickEntry';
import { useAuth } from '../lib/auth';

const STATUSES = ['P', 'A', 'HD', 'L', 'WO', 'OT'];

export default function Attendance() {
  const { user, allowed } = useAuth();
  // a supervisor starts on their own team: the people who report to them
  const hasTeam = !!user?.employee_id && allowed('attendance', 'edit');
  const [f, set] = useQueryState({ tab: hasTeam ? 'team' : 'mark' });
  return (
    <>
      <PageHeader title="Attendance" subtitle="Enter daily attendance for the staff deployed at each site" />
      <Tabs value={f.tab} onChange={(t) => set({ tab: t })} tabs={[...(hasTeam ? [{ value: 'team', label: 'My team' }] : []), { value: 'mark', label: 'By site' }, { value: 'summary', label: 'Monthly summary' }]} />
      {f.tab === 'summary' ? <Summary f={f} set={set} /> : f.tab === 'team' && hasTeam ? <TeamMark f={f} set={set} /> : <Mark f={f} set={set} />}
    </>
  );
}

type P = { f: Record<string, string>; set: (p: Record<string, string | undefined>) => void };
type Value = { s: string; i: string; o: string };

const fromRow = (e: any): Value => ({ s: e.status ?? '', i: e.check_in?.slice(0, 5) ?? '', o: e.check_out?.slice(0, 5) ?? '' });

function Mark({ f, set }: P) {
  const { allowed } = useAuth();
  const toast = useToast();
  const [siteId, chooseSite] = useSite(f.site_id);
  const date = f.date ?? today();
  const yesterday = addDays(today(), -1);
  const { data, loading, error, reload } = useApi<any[]>(siteId ? `/attendance/sheet${qs({ site_id: siteId, date })}` : null);
  const [vals, setVals] = useState<Record<number, Value>>({});
  const [term, setTerm] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const editable = allowed('attendance', 'edit');

  useEffect(() => {
    if (data) setVals(Object.fromEntries(data.map((e) => [e.employee_id, fromRow(e)])));
  }, [data]);

  const staff = data ?? [];
  const shown = staff.filter((e) => !term || `${e.name} ${e.code}`.toLowerCase().includes(term.toLowerCase()));
  const marked = staff.filter((e) => vals[e.employee_id]?.s).length;
  const dirty = staff.some((e) => JSON.stringify(vals[e.employee_id]) !== JSON.stringify(fromRow(e)));
  useUnsavedWarning(dirty);
  const update = (id: number, change: Partial<Value>) => setVals((all) => ({ ...all, [id]: { ...(all[id] ?? { s: '', i: '', o: '' }), ...change } }));

  const markAllPresent = () => setVals((all) => Object.fromEntries(staff.map((e) => {
    const v = all[e.employee_id] ?? { s: '', i: '', o: '' };
    return [e.employee_id, { ...v, s: v.s || 'P' }];
  })));

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await api('/attendance', { body: { site_id: Number(siteId), date, lines: Object.entries(vals).filter(([, v]) => v.s).map(([id, v]) => ({ employee_id: Number(id), status: v.s, check_in: v.i, check_out: v.o })) } });
      toast('Attendance saved');
      reload();
    } catch (e: any) {
      setErr(e.message);
      toast(e.message, 'err'); // Save sits below a long list, so the box at the top may be out of view
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card>
        <div className="stack" style={{ gap: '.75rem' }}>
          <div className="entry-head">
            <div className="site"><SiteSelect value={siteId} onChange={(id) => { chooseSite(id); set({ site_id: id }); }} /></div>
            <Seg label="Day" value={date} onChange={(d) => set({ date: d })} options={[{ value: yesterday, label: 'Yesterday' }, { value: today(), label: 'Today' }]} />
            <input type="date" className="input" max={today()} value={date} onChange={(e) => set({ date: e.target.value })} aria-label="Date" />
          </div>
          <div className="sheet-tools">
            <SearchBox value={term} onChange={setTerm} placeholder="Search staff…" />
            {editable && staff.length > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={markAllPresent}>Mark the rest present</button>}
          </div>
          <ErrorBox>{error || err}</ErrorBox>
          {loading && !data ? <Spinner /> : !staff.length ? <div className="empty">No staff deployed at this site on this date.</div> : (
            <div className="sheet">
              {!shown.length && <div className="empty">No staff match</div>}
              {shown.map((e) => {
                const v = vals[e.employee_id] ?? { s: '', i: '', o: '' };
                return (
                  <div key={e.employee_id} className={`sheet-row ${v.s ? 'picked' : ''}`}>
                    <div className="sheet-item">
                      <strong>{e.name}</strong>
                      <div className="sheet-info">{e.code} · {e.designation} · {e.shift}</div>
                    </div>
                    <div className="seg seg-lg" role="radiogroup" aria-label={`Status for ${e.name}`}>
                      {STATUSES.map((s) => <button key={s} type="button" role="radio" aria-checked={v.s === s} disabled={!editable} title={ATT_LABEL[s]} className={v.s === s ? 'active' : ''} onClick={() => update(e.employee_id, { s: v.s === s ? '' : s })}>{s}</button>)}
                    </div>
                    <div className="att-times">
                      <input className="input" type="time" disabled={!editable} value={v.i} aria-label={`${e.name} check in`} onChange={(ev) => update(e.employee_id, { i: ev.target.value })} />
                      <input className="input" type="time" disabled={!editable} value={v.o} aria-label={`${e.name} check out`} onChange={(ev) => update(e.employee_id, { o: ev.target.value })} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <p className="muted small">{Object.entries(ATT_LABEL).map(([k, l]) => `${k} = ${l}`).join(' · ')}</p>
        </div>
      </Card>
      {editable && staff.length > 0 && (
        <div className="action-bar">
          <span className="muted small grow">{marked} of {staff.length} marked for {fmtDate(date)}{dirty ? ' · Not saved yet' : ''}</span>
          <button className="btn" disabled={busy || loading || !dirty} onClick={save}>{busy ? 'Saving…' : 'Save attendance'}</button>
        </div>
      )}
    </>
  );
}

const payFor = (r: any) => (r.monthly_salary ? (r.monthly_salary / (r.days_in_month || 30)) * r.payable_days : 0) + Number(r.room_rent ?? 0);

/** A supervisor marks attendance for the people who report to them, wherever they are deployed */
function TeamMark({ f, set }: P) {
  const toast = useToast();
  const date = f.date ?? today();
  const yesterday = addDays(today(), -1);
  const { data, loading, error, reload } = useApi<any[]>(`/attendance/team${qs({ date })}`);
  const [vals, setVals] = useState<Record<number, Value>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (data) setVals(Object.fromEntries(data.map((e) => [e.employee_id, fromRow(e)])));
  }, [data]);

  const team = data ?? [];
  const marked = team.filter((e) => vals[e.employee_id]?.s).length;
  const dirty = team.some((e) => JSON.stringify(vals[e.employee_id]) !== JSON.stringify(fromRow(e)));
  useUnsavedWarning(dirty);
  const update = (id: number, change: Partial<Value>) => setVals((all) => ({ ...all, [id]: { ...(all[id] ?? { s: '', i: '', o: '' }), ...change } }));

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await api('/attendance/team', { body: { date, lines: Object.entries(vals).filter(([, v]) => v.s).map(([id, v]) => ({ employee_id: Number(id), status: v.s, check_in: v.i, check_out: v.o })) } });
      toast('Team attendance saved');
      reload();
    } catch (e: any) {
      setErr(e.message);
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card>
        <div className="stack" style={{ gap: '.75rem' }}>
          <div className="entry-head">
            <Seg label="Day" value={date} onChange={(d) => set({ date: d })} options={[{ value: yesterday, label: 'Yesterday' }, { value: today(), label: 'Today' }]} />
            <input type="date" className="input" max={today()} value={date} onChange={(e) => set({ date: e.target.value })} aria-label="Date" />
            {team.length > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setVals((all) => Object.fromEntries(team.map((e) => [e.employee_id, { ...(all[e.employee_id] ?? { i: '', o: '' }), s: all[e.employee_id]?.s || 'P' }])))}>Mark the rest present</button>}
          </div>
          <ErrorBox>{error || err}</ErrorBox>
          {loading && !data ? <Spinner /> : !team.length ? <div className="empty">Nobody reports to you yet. An admin sets "Reports to" on each employee.</div> : (
            <div className="sheet">
              {team.map((e) => {
                const v = vals[e.employee_id] ?? { s: '', i: '', o: '' };
                return (
                  <div key={e.employee_id} className={`sheet-row ${v.s ? 'picked' : ''}`}>
                    <div className="sheet-item">
                      <strong>{e.name}</strong>
                      <div className="sheet-info">{e.code} · {e.designation} · {e.site_name ?? 'not deployed'}{e.shift ? ` · ${e.shift}` : ''}</div>
                    </div>
                    <div className="seg seg-lg" role="radiogroup" aria-label={`Status for ${e.name}`}>
                      {STATUSES.map((s) => <button key={s} type="button" role="radio" aria-checked={v.s === s} title={ATT_LABEL[s]} className={v.s === s ? 'active' : ''} onClick={() => update(e.employee_id, { s: v.s === s ? '' : s })}>{s}</button>)}
                    </div>
                    <div className="att-times">
                      <input className="input" type="time" value={v.i} aria-label={`${e.name} check in`} onChange={(ev) => update(e.employee_id, { i: ev.target.value })} />
                      <input className="input" type="time" value={v.o} aria-label={`${e.name} check out`} onChange={(ev) => update(e.employee_id, { o: ev.target.value })} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <p className="muted small">{Object.entries(ATT_LABEL).map(([k, l]) => `${k} = ${l}`).join(' · ')}</p>
        </div>
      </Card>
      {team.length > 0 && (
        <div className="action-bar">
          <span className="muted small grow">{marked} of {team.length} marked for {fmtDate(date)}{dirty ? ' · Not saved yet' : ''}</span>
          <button className="btn" disabled={busy || loading || !dirty} onClick={save}>{busy ? 'Saving…' : 'Save team attendance'}</button>
        </div>
      )}
    </>
  );
}

function Summary({ f, set }: P) {
  const month = f.month ?? today().slice(0, 7);
  const { data, loading } = useApi<any[]>(`/attendance/summary${qs({ month, region_id: f.region_id, client_id: f.client_id, site_id: f.site_id })}`);
  const n = (k: string, label: string) => ({ key: k, label, align: 'right' as const, sum: true, render: (r: any) => num(r[k]) });
  return (
    <>
      <SliceBar values={f} set={set} show={['region', 'client', 'site']} extra={<input type="month" className="input" style={{ width: 170 }} value={month} onChange={(e) => set({ month: e.target.value })} aria-label="Month" />} />
      <Card pad={false}>
        <DataTable loading={loading} rows={data} exportName={`attendance-${month}`} rowKey={(r) => `${r.employee_id}-${r.site_name}`} columns={[
          { key: 'name', label: 'Employee', primary: true, render: (r) => <span>{r.name} <span className="muted small">{r.code}</span></span> },
          { key: 'site_name', label: 'Site' },
          n('present', 'Present'), n('half_day', 'Half day'), n('overtime', 'OT'), n('absent', 'Absent'), n('leave', 'Leave'), n('week_off', 'Week off'),
          n('payable_days', 'Payable days'),
          { key: 'monthly_salary', label: 'Salary', align: 'right', hideMobile: true, render: (r) => (r.monthly_salary ? money(r.monthly_salary) : '—') },
          { key: 'room_rent', label: 'Room rent', align: 'right', hideMobile: true, sum: true, render: (r) => money(r.room_rent ?? 0) },
          // salary for the days worked plus the full room rent allowance
          { key: 'wages', label: 'Est. pay', align: 'right', sum: true, value: (r) => payFor(r), render: (r) => money(r.wages ?? payFor(r)) },
        ]} />
      </Card>
    </>
  );
}
