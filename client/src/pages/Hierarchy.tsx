import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { invalidateLookups, useApi } from '../lib/hooks';
import { DESIGNATION_PARENTS, DESIGNATIONS, siteLabel } from '../lib/format';
import { Badge, Card, ErrorBox, Icon, PageHeader, Spinner, Tabs, useToast } from '../components/ui';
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
  designation_parents: Record<string, string | null> | null;
}

/** The reporting chain upwards from a designation, e.g. Barista › Site Manager › Supervisor › Ops Head */
const chainOf = (d: string, parents: Record<string, string | null>) => {
  const out = [d];
  for (let p = parents[d]; p && !out.includes(p); p = parents[p] ?? null) out.push(p);
  return out;
};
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
  const [tab, setTab] = useState<'positions' | 'designations'>('positions');
  const [parentDraft, setParentDraft] = useState<Record<string, string | null> | null>(null);
  const [levelErr, setLevelErr] = useState('');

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

  const levels = [...new Set([...DESIGNATIONS, ...data.levels])];
  // saved reporting lines win; designations nobody has set yet fall back to the defaults
  const parents: Record<string, string | null> = Object.fromEntries(levels.map((l) => [l, data.designation_parents?.[l] !== undefined ? data.designation_parents[l] : DESIGNATION_PARENTS[l] ?? null]));
  const reportsTo = (l: string) => levels.filter((x) => parents[x] === l);

  const startNew = (parentId: number | null) => {
    setErr('');
    setSelected(null);
    setTab('positions');
    const parent = parentId ? byId.get(parentId) : undefined;
    // a new position defaults to the first designation that reports to its parent's designation
    const tops = levels.filter((l) => !parents[l]);
    const nextLevel = parent ? reportsTo(parent.level)[0] ?? parent.level : tops[0] ?? DESIGNATIONS[0];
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
  // "Sits under": positions of the designation this one reports to come first
  const expectedParent = draft ? parents[draft.level] ?? null : null;
  const candidates = nodes.filter((n) => !excluded.has(n.id));
  const usual = candidates.filter((n) => expectedParent && n.level === expectedParent);
  const others = candidates.filter((n) => !usual.includes(n));
  const chosenParent = draft?.parent_id ? byId.get(Number(draft.parent_id)) : undefined;
  const mismatch = draft && (chosenParent ? (expectedParent ? chosenParent.level !== expectedParent : true) : !!expectedParent && usual.length > 0);

  const lv = parentDraft ?? parents;
  const levelLoop = (d: string, p: string | null) => !!p && chainOf(p, { ...lv, [d]: p }).includes(d);
  const renderLevels = (parent: string | null, depth: number, seen: Set<string>): React.ReactNode => levels.filter((l) => (levels.includes(lv[l] ?? '') ? lv[l] : null) === parent && !seen.has(l)).map((l) => (
    <div key={l}>
      <div className="tree-row" style={{ paddingLeft: `${0.75 + depth * 1.25}rem`, cursor: 'default' }}>
        <span className="grow"><strong>{l}</strong> <span className="muted small">· {nodes.filter((n) => n.level === l).length} position(s) · {data.employees.filter((e) => e.active && e.designation === l).length} employee(s)</span></span>
      </div>
      {renderLevels(l, depth + 1, new Set([...seen, l]))}
    </div>
  ));
  const saveLevels = async () => {
    setLevelErr('');
    setBusy(true);
    try {
      await api('/hierarchy/designations', { method: 'PUT', body: { parents: lv } });
      toast('Designation levels saved');
      setParentDraft(null);
      reload();
    } catch (e: any) {
      setLevelErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const misplaced = nodes.filter((n) => {
    const p = n.parent_id ? byId.get(n.parent_id) : undefined;
    const want = parents[n.level] ?? null;
    return p ? p.level !== want : false;
  });

  return (
    <>
      <PageHeader title="Hierarchy map" subtitle="Build the reporting tree by designation (e.g. Ops Head › Supervisor › Site Manager). Sites belong to positions and employees are mapped to positions; everyone sees every site below their position — even after an employee leaves."
        actions={canEdit && <button className="btn" onClick={() => startNew(null)}><Icon name="plus" size={16} /> Top-level position</button>} />
      <div style={{ marginBottom: '1rem' }}>
        <Tabs value={tab} onChange={setTab} tabs={[{ value: 'positions', label: 'Positions' }, { value: 'designations', label: 'Designation levels' }]} />
      </div>
      {tab === 'designations' ? (
        <div className="grid grid-2" style={{ alignItems: 'start' }}>
          <Card title="Who each designation reports to" pad={false}>
            <div className="dt-scroll">
              <table className="table">
                <thead><tr><th>Designation</th><th>Reports to</th></tr></thead>
                <tbody>
                  {levels.map((l) => (
                    <tr key={l}>
                      <td><strong>{l}</strong><div className="muted small">{lv[l] ? chainOf(l, lv).join(' › ') : 'Top level'}</div></td>
                      <td>
                        <select className="input" value={lv[l] ?? ''} disabled={!canEdit} aria-label={`${l} reports to`}
                          onChange={(e) => setParentDraft({ ...lv, [l]: e.target.value || null })}>
                          <option value="">— Top level</option>
                          {levels.filter((x) => x !== l && !levelLoop(l, x)).map((x) => <option key={x} value={x}>{x}</option>)}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {canEdit && (
              <div className="stack" style={{ padding: '.85rem', gap: '.6rem' }}>
                <ErrorBox>{levelErr}</ErrorBox>
                <div className="row gap" style={{ justifyContent: 'flex-end' }}>
                  <button className="btn btn-ghost" onClick={() => { setParentDraft({ ...Object.fromEntries(levels.map((l) => [l, DESIGNATION_PARENTS[l] ?? null])) }); setLevelErr(''); }}>Use defaults</button>
                  <button className="btn btn-ghost" disabled={!parentDraft} onClick={() => { setParentDraft(null); setLevelErr(''); }}>Undo changes</button>
                  <button className="btn" disabled={busy || !parentDraft} onClick={saveLevels}>{busy ? 'Saving…' : 'Save levels'}</button>
                </div>
              </div>
            )}
          </Card>
          <Card title={parentDraft ? 'Preview (not saved yet)' : 'Designation tree'} pad={false}>
            <div className="tree">{renderLevels(null, 0, new Set())}</div>
            <p className="muted small" style={{ padding: '0 .85rem .85rem' }}>New positions default to the designation that reports to the position above, and "Sits under" suggests positions of the right designation first. Existing positions are not moved.</p>
          </Card>
        </div>
      ) : (<>
      {unassigned > 0 && <div className="alert-box info">{unassigned} active site{unassigned === 1 ? ' is' : 's are'} not placed in the hierarchy yet.</div>}
      {misplaced.length > 0 && <div className="alert-box info">{misplaced.length} position{misplaced.length === 1 ? ' sits' : 's sit'} under a designation other than the one set in Designation levels: {misplaced.slice(0, 4).map((n) => n.name).join(', ')}{misplaced.length > 4 ? '…' : ''}.</div>}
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
                <Field label="Sits under" hint={mismatch ? (expectedParent ? `${draft.level} usually reports to ${expectedParent}` : `${draft.level} is set as top level`) : undefined}>
                  <select className="input" value={draft.parent_id} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, parent_id: e.target.value })}>
                    <option value="">— Top level</option>
                    {usual.length > 0 && <optgroup label={`${expectedParent} positions`}>{usual.map((n) => <option key={n.id} value={n.id}>{n.name} ({n.level})</option>)}</optgroup>}
                    {others.length > 0 && (usual.length > 0
                      ? <optgroup label="Other positions">{others.map((n) => <option key={n.id} value={n.id}>{n.name} ({n.level})</option>)}</optgroup>
                      : others.map((n) => <option key={n.id} value={n.id}>{n.name} ({n.level})</option>))}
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
      </>)}
    </>
  );
}
