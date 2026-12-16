import { useEffect, useState } from 'react';
import { api, qs } from '../lib/api';
import { useApi, useQueryState } from '../lib/hooks';
import { fmtDateTime } from '../lib/format';
import { Badge, Card, ErrorBox, Icon, PageHeader, Spinner, Stat, Tabs, useToast } from '../components/ui';
import { Field, Input, Modal } from '../components/Form';
import { DataTable } from '../components/DataTable';
import { SliceBar, defaultRange } from '../components/Filters';
import { useAuth } from '../lib/auth';

const KIND: Record<string, { label: string; tone: string }> = {
  REPORT: { label: 'Reported', tone: 'blue' }, SERVER: { label: 'Server error', tone: 'red' }, APP: { label: 'App error', tone: 'amber' },
};
const kind = (s: string) => KIND[s] ?? { label: s, tone: 'gray' };

/** Everything a developer needs, as text to paste into a message */
const asText = (p: any) => [
  `${kind(p.source).label}: ${p.message}`, `Reference: ${p.refs.join(', ')}`, `When: ${p.first_at} to ${p.last_at} (${p.times} time${p.times > 1 ? 's' : ''})`,
  `User: ${p.user_name ?? 'not signed in'} (${p.role_name ?? '-'})`, `Where: ${[p.method, p.path, p.status, p.code].filter(Boolean).join(' ')}`,
  `Version: ${p.version ?? '-'}`, `Device: ${p.user_agent ?? '-'}`, p.details && `Details: ${JSON.stringify(p.details, null, 2)}`, p.stack && `Stack:\n${p.stack}`,
].filter(Boolean).join('\n');

export default function Problems() {
  const [f, set] = useQueryState({ ...defaultRange(30), state: 'OPEN' });
  const [term, setTerm] = useState(f.q ?? '');
  const { data, loading, error, reload } = useApi<any[]>(`/problems${qs({ from: f.from, to: f.to, state: f.state, source: f.source, q: f.q })}`);
  const [id, setId] = useState<number | null>(null);

  return (
    <>
      <PageHeader title="Problem log" subtitle="Problems people reported and errors the app caught. Search by the reference someone gives you." />
      <form className="row gap" onSubmit={(e) => { e.preventDefault(); set({ q: term.trim() }); }}>
        <div style={{ flex: '1 1 220px', maxWidth: 420 }}><Input value={term} placeholder="Reference, message or person" aria-label="Search problems" onChange={(e) => setTerm(e.target.value)} /></div>
        <button className="btn">Search</button>
        {f.q && <button type="button" className="btn btn-ghost" onClick={() => { setTerm(''); set({ q: '' }); }}>Clear</button>}
      </form>
      {!f.q && <>
        <Tabs value={f.state as string} onChange={(v) => set({ state: v })} tabs={[{ value: 'OPEN', label: 'Open' }, { value: 'RESOLVED', label: 'Resolved' }, { value: 'ALL', label: 'All' }]} />
        <SliceBar values={f} set={set} show={['dates']} extra={
          <select className="input" value={f.source ?? ''} aria-label="Kind" onChange={(e) => set({ source: e.target.value })}>
            <option value="">All kinds</option>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>} />
      </>}
      <ErrorBox>{error}</ErrorBox>
      <Card pad={false}>
        <DataTable loading={loading} rows={data} exportName="problem-log" search={false} onRowClick={(r) => setId(r.id)} empty="No problems found" columns={[
          { key: 'message', label: 'Problem', primary: true, render: (r) => <span style={{ overflowWrap: 'anywhere' }}>{r.message.slice(0, 160)}</span> },
          { key: 'source', label: 'Kind', value: (r) => kind(r.source).label, render: (r) => <Badge tone={kind(r.source).tone}>{kind(r.source).label}</Badge> },
          { key: 'last_at', label: 'Last seen', render: (r) => fmtDateTime(r.last_at), value: (r) => r.last_at },
          { key: 'times', label: 'Times', align: 'right' },
          { key: 'user_name', label: 'Person', render: (r) => r.user_name ?? 'Not signed in' },
          { key: 'path', label: 'Where', render: (r) => <span className="small" style={{ overflowWrap: 'anywhere' }}>{r.path ?? '—'}</span> },
          { key: 'ref', label: 'Reference', render: (r) => <span className="mono">{r.ref}</span> },
        ]} />
      </Card>
      {id !== null && <ProblemModal id={id} onClose={() => setId(null)} onSaved={() => { setId(null); reload(); }} />}
    </>
  );
}

function ProblemModal({ id, onClose, onSaved }: { id: number; onClose: () => void; onSaved: () => void }) {
  const { allowed } = useAuth();
  const toast = useToast();
  const { data: p, error } = useApi<any>(`/problems/${id}`);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setNote(p?.note ?? ''), [p]);

  const save = async (resolved: boolean) => {
    setBusy(true);
    setErr('');
    try {
      await api(`/problems/${id}`, { method: 'PUT', body: { resolved, note } });
      toast(resolved ? 'Marked as resolved' : 'Opened again');
      onSaved();
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };
  const copy = () => navigator.clipboard.writeText(asText(p)).then(() => toast('Copied. Paste it into a message to your developer.'), () => toast('Could not copy', 'err'));

  return (
    <Modal open wide onClose={onClose} title={p ? kind(p.source).label : 'Problem'} footer={p && <>
      <button className="btn btn-ghost" onClick={copy}><Icon name="clipboard" size={15} /> Copy details</button>
      {allowed('problems', 'edit') && <button className={`btn ${p.resolved_at ? 'btn-ghost' : ''}`} disabled={busy} onClick={() => save(!p.resolved_at)}>{p.resolved_at ? 'Open again' : 'Mark resolved'}</button>}
    </>}>
      <ErrorBox>{error || err}</ErrorBox>
      {!p ? !error && <Spinner /> : (
        <>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><strong>{p.message}</strong></p>
          <div className="stats">
            <Stat label="Person">{p.user_name ?? 'Not signed in'}</Stat>
            <Stat label="Role">{p.role_name ?? '—'}</Stat>
            <Stat label="First seen">{fmtDateTime(p.first_at)}</Stat>
            <Stat label="Last seen">{fmtDateTime(p.last_at)} · {p.times}×</Stat>
            <Stat label="Version">{p.version ?? '—'}</Stat>
            {p.status && <Stat label="Answer">{p.status}{p.code ? ` (${p.code})` : ''}</Stat>}
            {p.resolved_at && <Stat label="Resolved">{fmtDateTime(p.resolved_at)} · {p.resolved_by_name}</Stat>}
          </div>
          <p className="small" style={{ overflowWrap: 'anywhere' }}><span className="muted">Where:</span> {[p.method, p.path].filter(Boolean).join(' ') || '—'}<br />
            <span className="muted">Reference:</span> <span className="mono">{p.refs.join(', ')}</span><br /><span className="muted">Device:</span> {p.user_agent ?? '—'}</p>
          {p.details?.steps?.length > 0 && <div><strong className="small">What happened before it</strong><pre className="log-box">{p.details.steps.join('\n')}</pre></div>}
          {p.details && Object.keys(p.details).some((k) => k !== 'steps') && (
            <details className="more-details"><summary>Data sent</summary><pre className="log-box">{JSON.stringify({ ...p.details, steps: undefined }, null, 2)}</pre></details>)}
          {p.stack && <details className="more-details"><summary>Technical details</summary><pre className="log-box">{p.stack}</pre></details>}
          {allowed('problems', 'edit') && <Field label="Note"><Input value={note} placeholder="What was done about it" onChange={(e) => setNote(e.target.value)} /></Field>}
        </>
      )}
    </Modal>
  );
}
