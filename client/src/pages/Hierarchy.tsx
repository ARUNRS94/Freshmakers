import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { invalidateLookups, useApi } from '../lib/hooks';
import { DESIGNATIONS, siteLabel } from '../lib/format';
import { Badge, Card, ErrorBox, Icon, PageHeader, Spinner, useToast } from '../components/ui';
import { Field, Input } from '../components/Form';
import { MultiSelect } from '../components/MultiSelect';
import { useAuth } from '../lib/auth';

interface Node { id: number; name: string; level: string; parent_id: number | null; active: boolean; site_ids: number[]; user_ids: number[]; employee_ids: number[] }
interface Data {
  nodes: Node[];
  sites: { id: number; code: string; name: string; city: string | null; client_name: string; active: boolean }[];
  users: { id: number; name: string; username: string | null; email: string | null; active: boolean; role_name: string }[];
  employees: { id: number; code: string; name: string; designation: string; active: boolean }[];
  levels: string[];
}
type Draft = { id?: number; name: string; level: string; parent_id: string; active: boolean; site_ids: string[]; user_ids: string[]; employee_ids: string[] };

/** Configurable hierarchy: sites hang off positions, people are mapped to positions, everyone sees the sites below them */
export default function Hierarchy() {
  const toast = useToast();
  const { allowed } = useAuth();
  const canEdit = allowed('hierarchy', 'edit');
  const { data, loading, error, reload } = useApi<Data>('/hierarchy');
  const [selected, setSelected] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const nodes = data?.nodes ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = (id: number | null) => nodes.filter((n) => n.parent_id === id).sort((a, b) => a.name.localeCompare(b.name));
  const below = (id: number): number[] => children(id).flatMap((c) => [c.id, ...below(c.id)]);
  const allSites = (id: number) => new Set([id, ...below(id)].flatMap((n) => byId.get(n)?.site_ids ?? []));
  const siteOwner = new Map(nodes.flatMap((n) => n.site_ids.map((s) => [s, n] as const)));

  useEffect(() => {
    if (selected === null) return;
    const n = byId.get(selected);
    if (n) setDraft({ id: n.id, name: n.name, level: n.level, parent_id: n.parent_id ? String(n.parent_id) : '', active: n.active, site_ids: n.site_ids.map(String), user_ids: n.user_ids.map(String), employee_ids: n.employee_ids.map(String) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, data]);

  if (loading && !data) return <Spinner />;
  if (!data) return <ErrorBox>{error}</ErrorBox>;

  const startNew = (parentId: number | null) => {
    setErr('');
    setSelected(null);
    const parent = parentId ? byId.get(parentId) : undefined;
    // a new position defaults to the designation just below its parent's
    const at = parent ? DESIGNATIONS.indexOf(parent.level) : -1;
    const nextLevel = parent ? DESIGNATIONS[at + 1] ?? DESIGNATIONS[DESIGNATIONS.length - 1] : DESIGNATIONS[0];
    setDraft({ name: '', level: nextLevel, parent_id: parentId ? String(parentId) : '', active: true, site_ids: [], user_ids: [], employee_ids: [] });
  };

  const save = async () => {
    if (!draft) return;
    setErr('');
    if (!draft.name.trim()) return setErr('Give the position a name');
    setBusy(true);
    try {
      const body = { ...draft, parent_id: draft.parent_id ? Number(draft.parent_id) : null, site_ids: draft.site_ids.map(Number), user_ids: draft.user_ids.map(Number), employee_ids: draft.employee_ids.map(Number) };
      if (draft.id) await api(`/hierarchy/nodes/${draft.id}`, { method: 'PUT', body });
      else {
        const r = await api<{ id: number }>('/hierarchy/nodes', { body });
        setSelected(r.id);
      }
      invalidateLookups();
      toast('Hierarchy saved. People see the change on their next action.');
      reload();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!draft?.id || !confirm(`Delete "${draft.name}"? Its sites become unassigned.`)) return;
    try {
      await api(`/hierarchy/nodes/${draft.id}`, { method: 'DELETE' });
      toast('Position deleted');
      setSelected(null);
      setDraft(null);
      reload();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const renderTree = (parentId: number | null, depth: number): React.ReactNode => children(parentId).map((n) => {
    const total = allSites(n.id).size;
    const people = [...n.employee_ids.map((e) => data.employees.find((x) => x.id === e)?.name), ...n.user_ids.map((u) => data.users.find((x) => x.id === u)?.name)].filter(Boolean);
    return (
      <div key={n.id}>
        <button type="button" className={`tree-row ${selected === n.id ? 'on' : ''} ${n.active ? '' : 'off'}`} style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }} onClick={() => { setErr(''); setSelected(n.id); }}>
          <span className="grow">
            <strong>{n.name}</strong> <Badge tone="gray">{n.level}</Badge>{!n.active && <Badge tone="gray">Inactive</Badge>}
            <span className="muted small"> · {total} site{total === 1 ? '' : 's'}{people.length ? ` · ${people.join(', ')}` : ' · nobody mapped'}</span>
          </span>
        </button>
        {renderTree(n.id, depth + 1)}
      </div>
    );
  });

  const excluded = draft?.id ? new Set([draft.id, ...below(draft.id)]) : new Set<number>();
  const unassigned = data.sites.filter((s) => s.active && !siteOwner.has(s.id)).length;
  const levels = [...new Set([...DESIGNATIONS, ...data.levels])];

  return (
    <>
      <PageHeader title="Hierarchy map" subtitle="Build the reporting tree by designation (e.g. Ops Head › Supervisor › Site Manager). Sites belong to positions and employees are mapped to positions; everyone sees every site below their position — even after an employee leaves."
        actions={canEdit && <button className="btn" onClick={() => startNew(null)}><Icon name="plus" size={16} /> Top-level position</button>} />
      {unassigned > 0 && <div className="alert-box info">{unassigned} active site{unassigned === 1 ? ' is' : 's are'} not placed in the hierarchy yet.</div>}
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Card title="Positions" pad={false}>
          {!nodes.length ? <div className="empty">No positions yet. Start with a top-level one, such as an Ops Head.</div> : <div className="tree">{renderTree(null, 0)}</div>}
        </Card>
        {draft ? (
          <Card title={draft.id ? `Edit ${draft.name || 'position'}` : 'New position'} actions={draft.id && canEdit && <button className="btn btn-ghost btn-sm" onClick={() => startNew(draft.id!)}><Icon name="plus" size={15} /> Position under this</button>}>
            <div className="stack" style={{ gap: '.8rem' }}>
              <ErrorBox>{err}</ErrorBox>
              <div className="form-grid">
                <Field label="Designation" required>
                  <select className="input" value={draft.level} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, level: e.target.value })}>
                    {levels.map((l) => <option key={l} value={l}>{l}</option>)}
                  </select>
                </Field>
                <Field label="Position name" required hint="e.g. Supervisor – Delhi North"><Input value={draft.name} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Supervisor – Delhi North" /></Field>
                <Field label="Sits under">
                  <select className="input" value={draft.parent_id} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, parent_id: e.target.value })}>
                    <option value="">— Top level</option>
                    {nodes.filter((n) => !excluded.has(n.id)).map((n) => <option key={n.id} value={n.id}>{n.name} ({n.level})</option>)}
                  </select>
                </Field>
                <Field label="Active"><label className="check"><input type="checkbox" checked={draft.active} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} /> In use</label></Field>
              </div>
              <Field label="Employees in this position" hint="Their logins see the sites below. Replace a person here when they leave; the sites stay.">
                <MultiSelect label="Employees" disabled={!canEdit} value={draft.employee_ids} onChange={(v) => setDraft({ ...draft, employee_ids: v })}
                  options={[...data.employees].sort((a, b) => Number(b.designation === draft.level) - Number(a.designation === draft.level))
                    .map((e) => ({ value: e.id, label: `${e.name} (${e.code}) · ${e.designation}${e.active ? '' : ' (inactive)'}` }))} />
              </Field>
              <details className="more-details" open={draft.user_ids.length > 0}>
                <summary>Logins without an employee record ({draft.user_ids.length})</summary>
                <MultiSelect label="Logins" disabled={!canEdit} value={draft.user_ids} onChange={(v) => setDraft({ ...draft, user_ids: v })}
                  options={data.users.map((u) => ({ value: u.id, label: `${u.name} · ${u.role_name}${u.active ? '' : ' (disabled)'}` }))} />
              </details>
              <Field label="Sites in this position" hint="A site belongs to one position. Picking one that sits elsewhere moves it here.">
                <MultiSelect label="Sites" disabled={!canEdit} value={draft.site_ids} onChange={(v) => setDraft({ ...draft, site_ids: v })}
                  options={data.sites.map((s) => ({ value: s.id, label: `${siteLabel(s)}${s.active ? '' : ' (inactive)'}` }))}
                  note={(o) => { const owner = siteOwner.get(Number(o.value)); return owner && owner.id !== draft.id ? `now in ${owner.name}` : undefined; }} />
              </Field>
              {draft.id && <p className="muted small">With the positions below it, this covers {allSites(draft.id).size} site(s).</p>}
              {canEdit && (
                <div className="row gap" style={{ justifyContent: 'flex-end' }}>
                  {draft.id && <button className="btn btn-ghost" style={{ marginRight: 'auto', color: 'var(--red)' }} onClick={remove}>Delete</button>}
                  <button className="btn btn-ghost" onClick={() => { setDraft(null); setSelected(null); }}>Cancel</button>
                  <button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save position'}</button>
                </div>
              )}
            </div>
          </Card>
        ) : (
          <Card><div className="empty">Choose a position to see and change its people and sites.</div></Card>
        )}
      </div>
    </>
  );
}
