import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DESIGNATIONS, siteLabel } from '../lib/format';
import { api } from '../lib/api';
import { invalidateLookups, useApi, useLookups, useQueryState } from '../lib/hooks';
import { Badge, Card, ErrorBox, Icon, PageHeader, Spinner, Tabs, useToast } from '../components/ui';
import { Field, Input, Modal, Select } from '../components/Form';
import { DataTable } from '../components/DataTable';
import { useAuth } from '../lib/auth';
import { CredentialsModal, type Credentials } from '../components/Credentials';
import { clearCompanyCache } from '../lib/pdf';

type AccessMap = Record<string, { view: boolean; edit: boolean }>;
interface Role { code: string; name: string; scope: string; built_in: boolean; user_count: number; access: AccessMap }
interface Module { key: string; label: string; group: string; has_view: boolean; has_edit: boolean }
interface RolesData { roles: Role[]; modules: Module[] }

const SCOPES = [{ value: 'SITES', label: 'Assigned sites only' }, { value: 'REGION', label: 'One region' }, { value: 'ALL', label: 'All sites' }];
const SCOPE_LABEL: Record<string, string> = { SITES: 'Assigned sites', REGION: 'Region', ALL: 'All sites', VENDOR: 'Own vendor account' };
/** Roles at the top, or outside the staff, who report to nobody (the server has the same list) */
const NO_MANAGER = ['ADMIN', 'VENDOR', 'OPS_HEAD', 'CBO'];
const STAGES = [{ code: 'MANAGER', label: 'Site Manager' }, { code: 'SUPERVISOR', label: 'Supervisor' }, { code: 'OPS_HEAD', label: 'Ops Head' }, { code: 'CBO', label: 'CBO' }];

export default function Users() {
  const [f, set] = useQueryState({ tab: 'users' });
  const roles = useApi<RolesData>('/roles');
  return (
    <>
      <PageHeader title="Users, roles & access" subtitle="Roles decide what people can do; site assignments decide what they can see" />
      <Tabs value={f.tab} onChange={(t) => set({ tab: t })} tabs={[{ value: 'users', label: 'Users' }, { value: 'roles', label: 'Roles & access' }]} />
      {f.tab === 'roles' ? <RolesAccess data={roles.data} loading={roles.loading} reload={roles.reload} /> : <UserList roles={roles.data?.roles ?? []} onChanged={roles.reload} />}
    </>
  );
}

function UserList({ roles, onChanged }: { roles: Role[]; onChanged: () => void }) {
  const lk = useLookups();
  const toast = useToast();
  const { user, allowed, isRole } = useAuth();
  const { data, loading, reload } = useApi<any[]>('/users');
  const settings = useApi<any>('/settings');
  const [edit, setEdit] = useState<any>(null);
  const [siteFilter, setSiteFilter] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [chain, setChain] = useState<string[]>([]);
  const canEdit = allowed('users', 'edit');
  const [creds, setCreds] = useState<Credentials | null>(null);

  const add = () => {
    setErr('');
    setEdit({ name: '', username: '', email: '', role: 'BARISTA', password: '', site_ids: [], active: true, employee_id: 'new', employee: {} });
  };
  // "Add user" on the Employee master opens this form
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (!params.has('add')) return;
    if (canEdit) add();
    setParams((p) => { p.delete('add'); return p; }, { replace: true });
  }, [params, setParams, canEdit]);

  const resetPassword = async () => {
    if (!confirm(`Reset the password for ${edit.name || 'this user'}? They will be signed out and given a one-time password.`)) return;
    try {
      const r = await api<{ login: string; password: string }>(`/users/${edit.id}/reset-password`, { body: {} });
      setCreds({ name: edit.name, login: r.login, password: r.password });
      setEdit(null);
      reload();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  useEffect(() => {
    if (settings.data) setChain(settings.data.indent_approval_chain);
  }, [settings.data]);

  const scopeOf = (code: string) => roles.find((r) => r.code === code)?.scope;

  const save = async () => {
    setErr('');
    if (needsManager && !edit.reports_to) return setErr('Choose who they report to. Their milk indents go to that person for approval.');
    setBusy(true);
    try {
      let note = 'User saved';
      const body = { ...edit, site_ids: scopeOf(edit.role) === 'SITES' ? edit.site_ids : [], reports_to: hasEmployee ? edit.reports_to || null : undefined };
      if (edit.id) await api(`/users/${edit.id}`, { method: 'PUT', body });
      else {
        const r = await api<{ id: number; password?: string; login: string; employee_code: string | null }>('/users', { body });
        if (r.password) setCreds({ name: edit.name || 'the new user', login: r.login, password: r.password });
        if (r.employee_code) note = `User saved and linked to employee ${r.employee_code}`;
      }
      invalidateLookups();
      toast(note);
      setEdit(null);
      reload();
      onChanged();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const saveChain = async () => {
    try {
      await api('/settings', { method: 'PUT', body: { indent_approval_chain: chain } });
      toast('Approval chain updated');
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };

  // site staff also see wherever their linked employee is deployed today and every site below them in the hierarchy map
  const reach = (u: any) => new Set<number>([...u.site_ids, ...(u.deployed_site_ids ?? []), ...(u.hierarchy_site_ids ?? [])]);
  const sitesText = (u: any) => (reach(u).size ? `${reach(u).size} site(s)` : u.employee_id ? 'Where deployed' : 'No sites');
  /** Why a site is ticked without being assigned to the login; such a site cannot be unticked here */
  const via = (u: any, id: number) => (u.site_ids.includes(id) ? '' : u.deployed_site_ids?.includes(id) ? 'deployed' : u.hierarchy_site_ids?.includes(id) ? 'hierarchy map' : '');
  const scopeText = (u: any) => (u.role_scope === 'SITES' ? sitesText(u) : u.role_scope === 'REGION' ? (u.region_name ? `${u.region_name} region` : 'All regions') : u.vendor_name ?? 'All sites');
  // the sites they reach first
  const sites = (lk?.sites ?? []).filter((s) => !siteFilter || `${siteLabel(s)} ${s.client_name}`.toLowerCase().includes(siteFilter.toLowerCase()));
  const editing = edit ? scopeOf(edit.role) : undefined;
  const self = edit?.id === user?.id;
  const isNew = edit?.employee_id === 'new' && editing !== 'VENDOR';
  const emp = edit?.employee ?? {};
  const setEmp = (k: string, v: string) => setEdit({ ...edit, employee: { ...emp, [k]: v } });
  // an employee has one login, so only offer people without one (and the one already linked here)
  const linkedNow = data?.find((u) => u.id === edit?.id)?.employee_id;
  const taken = new Set((data ?? []).map((u) => u.employee_id).filter((x) => x && x !== linkedNow));
  const freeEmployees = (lk?.employees ?? []).filter((x) => !taken.has(x.id));
  const assignable = roles.filter((r) => r.code !== 'ADMIN' || isRole());
  // who they report to sits on their employee record, so it is asked for whenever there is one
  const hasEmployee = !!edit && editing !== 'VENDOR' && (isNew || !!edit.employee_id);
  const needsManager = hasEmployee && !NO_MANAGER.includes(edit?.role);
  const managers = (lk?.employees ?? []).filter((x) => x.id !== Number(edit?.employee_id));

  return (
    <>
      <Card pad={false} title="Users" actions={canEdit && <button className="btn btn-sm" onClick={add}><Icon name="plus" size={15} /> Add user</button>}>
        <DataTable loading={loading} rows={data} exportName="users" onRowClick={canEdit ? (u) => { setErr(''); setEdit({ ...u, username: u.username ?? '', email: u.email ?? '', password: '', employee_id: u.employee_id ?? '', reports_to: u.reports_to ?? '', employee: {} }); } : undefined} columns={[
          { key: 'name', label: 'Name', primary: true },
          { key: 'login', label: 'Sign-in', value: (u) => u.username ?? u.email, render: (u) => <span>{u.username ?? u.email}{u.must_change_password && <span className="muted small"> · first sign-in pending</span>}</span> },
          { key: 'role_name', label: 'Role', render: (u) => <Badge tone="teal">{u.role_name}</Badge> },
          { key: 'scope', label: 'Can see', value: scopeText, render: scopeText },
          { key: 'employee_name', label: 'Employee', render: (u) => (u.employee_name ? <span>{u.employee_name} <span className="muted small">{u.employee_code}</span></span> : '—') },
          { key: 'active', label: 'Status', render: (u) => <Badge tone={u.active ? 'green' : 'gray'}>{u.active ? 'Active' : 'Disabled'}</Badge> },
        ]} />
      </Card>

      {allowed('settings', 'edit') && (
        <Card title="Indent approval chain" actions={<button className="btn btn-sm" onClick={saveChain}>Save chain</button>}>
          <p className="muted small" style={{ marginBottom: '.75rem' }}>Indents raised by a role skip stages at or below it. After the last stage, the indent goes to Supply Chain for fulfilment.</p>
          <div className="row gap">
            {STAGES.map((r) => (
              <label key={r.code} className="check"><input type="checkbox" checked={chain.includes(r.code)}
                onChange={(e) => setChain(STAGES.map((s) => s.code).filter((x) => (x === r.code ? e.target.checked : chain.includes(x))))} /> {r.label}</label>
            ))}
          </div>
        </Card>
      )}

      {allowed('settings', 'edit') && <CompanyCard />}

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Edit user' : 'Add user'} wide
        footer={<>{edit?.id && !self && <button className="btn btn-ghost" style={{ marginRight: 'auto' }} onClick={resetPassword}>Reset password</button>}<button className="btn btn-ghost" onClick={() => setEdit(null)}>Cancel</button><button className="btn" disabled={busy} onClick={save}>Save</button></>}>
        <ErrorBox>{err}</ErrorBox>
        {edit && (
          <>
            <div className="form-grid">
              <Field label="Name" required={!edit.employee_id || isNew} hint={edit.id && edit.employee_id && edit.employee_id !== 'new' ? 'Also changes the name on the employee record' : undefined}><Input value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
              <Field label="Username" hint="Letters, numbers, dot, dash or underscore"><Input autoCapitalize="none" spellCheck={false} value={edit.username} onChange={(e) => setEdit({ ...edit, username: e.target.value })} /></Field>
              <Field label="Email" hint={isNew ? 'With no username or email, they sign in with their employee code' : 'Username or email is needed to sign in'}><Input type="email" value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></Field>
              <Field label="Role" required hint={self ? 'You cannot change your own role' : undefined}>
                <Select value={edit.role} disabled={self} onChange={(e) => setEdit({ ...edit, role: e.target.value })} options={assignable.map((r) => ({ value: r.code, label: r.name }))} />
              </Field>
              <Field label={edit.id ? 'New password' : 'Password'} hint={edit.id ? 'Leave blank to keep current. Prefer Reset password.' : 'Leave blank to get a one-time password'}>
                <Input type="password" autoComplete="new-password" value={edit.password} onChange={(e) => setEdit({ ...edit, password: e.target.value })} />
              </Field>
              {editing !== 'VENDOR' && !edit.id && (
                <Field label="Employee record" hint={isNew ? 'Added to the Employee master when you save' : 'Lets this person use My attendance'}>
                  <Select value={edit.employee_id} placeholder={edit.id ? 'None' : undefined} onChange={(e) => setEdit({ ...edit, employee_id: e.target.value })}
                    options={[...(edit.id && linkedNow ? [] : [{ value: 'new', label: 'Create a new employee' }]), ...freeEmployees.map((x) => ({ value: x.id, label: `${x.name} (${x.code})` }))]} />
                </Field>
              )}
              {hasEmployee && (
                <Field label="Reports to" required={needsManager} hint={needsManager ? 'Their milk indents go to this person for approval' : 'Not needed for this role'}>
                  <Select value={edit.reports_to ?? ''} placeholder="Select…" onChange={(e) => setEdit({ ...edit, reports_to: e.target.value })}
                    options={managers.map((x) => ({ value: x.id, label: `${x.name} (${x.code}) · ${x.designation}` }))} />
                </Field>
              )}
              {editing === 'REGION' && (
                <Field label="Region" hint="Blank = all regions">
                  <Select value={edit.region_id ?? ''} placeholder="All regions" onChange={(e) => setEdit({ ...edit, region_id: e.target.value })} options={(lk?.regions ?? []).map((r) => ({ value: r.id, label: r.name }))} />
                </Field>
              )}
              {editing === 'VENDOR' && (
                <Field label="Vendor" required>
                  <Select value={edit.vendor_id ?? ''} placeholder="Select…" onChange={(e) => setEdit({ ...edit, vendor_id: e.target.value })} options={(lk?.vendors ?? []).map((v) => ({ value: v.id, label: v.name }))} />
                </Field>
              )}
              <Field label="Active"><label className="check"><input type="checkbox" checked={edit.active} disabled={self} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Can sign in</label></Field>
            </div>
            {isNew && (
              <div className="stack" style={{ gap: '.5rem' }}>
                <strong>Employee details</strong>
                <div className="form-grid">
                  <Field label="Employee code" hint="Leave blank for the next number"><Input value={emp.code ?? ''} onChange={(e) => setEmp('code', e.target.value)} /></Field>
                  <Field label="Designation"><Select value={emp.designation ?? ''} placeholder="Same as role" onChange={(e) => setEmp('designation', e.target.value)} options={DESIGNATIONS.map((d) => ({ value: d, label: d }))} /></Field>
                  <Field label="Phone"><Input type="tel" value={emp.phone ?? ''} onChange={(e) => setEmp('phone', e.target.value)} /></Field>
                  <Field label="Joining date"><Input type="date" value={emp.joining_date ?? ''} onChange={(e) => setEmp('joining_date', e.target.value)} /></Field>
                  <Field label="Monthly salary (₹)"><Input type="number" min="0" step="any" value={emp.monthly_salary ?? ''} onChange={(e) => setEmp('monthly_salary', e.target.value)} /></Field>
                  <Field label="Room rent allowance (₹/month)"><Input type="number" min="0" step="any" value={emp.room_rent ?? ''} onChange={(e) => setEmp('room_rent', e.target.value)} /></Field>
                </div>
              </div>
            )}
            {editing === 'SITES' && (
              <div className="stack" style={{ gap: '.5rem' }}>
                <div className="row gap">
                  <strong className="grow">Sites ({reach(edit).size})</strong>
                  <input className="input" style={{ maxWidth: 220 }} placeholder="Filter sites…" value={siteFilter} onChange={(e) => setSiteFilter(e.target.value)} />
                </div>
                <div style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 10, padding: '.5rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '.3rem' }}>
                  {[...sites].sort((a, b) => Number(!reach(edit).has(a.id)) - Number(!reach(edit).has(b.id))).map((s) => (
                    <label key={s.id} className="check small" title={via(edit, s.id) ? `From the ${via(edit, s.id)}; change it there` : undefined}>
                      <input type="checkbox" checked={reach(edit).has(s.id)} disabled={!!via(edit, s.id)}
                        onChange={(e) => setEdit({ ...edit, site_ids: e.target.checked ? [...edit.site_ids, s.id] : edit.site_ids.filter((x: number) => x !== s.id) })} />
                      <span>{siteLabel(s)}{via(edit, s.id) && <span className="muted"> · {via(edit, s.id)}</span>}</span>
                    </label>
                  ))}
                </div>
                {reach(edit).size > edit.site_ids.length && <span className="muted small">Sites marked “deployed” come from Deployments and “hierarchy map” from the Hierarchy map. Change them there.</span>}
              </div>
            )}
          </>
        )}
      </Modal>
      <CredentialsModal creds={creds} onClose={() => setCreds(null)} />
    </>
  );
}

/** Printed at the top of purchase orders, GRNs, delivery challans and invoices */
function CompanyCard() {
  const toast = useToast();
  const { data } = useApi<any>('/settings');
  const [co, setCo] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    if (data) setCo({ name: '', address: '', gstin: '', phone: '', email: '', ...(data.company ?? {}) });
  }, [data]);
  if (!co) return null;
  const save = async () => {
    try {
      await api('/settings', { method: 'PUT', body: { company: co } });
      clearCompanyCache();
      toast('Company details saved');
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };
  const field = (k: string, label: string, span = false) => (
    <Field label={label} className={span ? 'span-all' : ''}><Input value={co[k] ?? ''} onChange={(e) => setCo({ ...co, [k]: e.target.value })} /></Field>
  );
  return (
    <Card title="Company details on documents" actions={<button className="btn btn-sm" onClick={save}>Save details</button>}>
      <div className="form-grid">
        {field('name', 'Company name')}{field('gstin', 'GSTIN')}{field('phone', 'Phone')}{field('email', 'Email')}{field('address', 'Address', true)}
      </div>
    </Card>
  );
}

function RolesAccess({ data, loading, reload }: { data?: RolesData; loading: boolean; reload: () => void }) {
  const toast = useToast();
  const { isRole } = useAuth();
  const [code, setCode] = useState('BARISTA');
  const [draft, setDraft] = useState<AccessMap>({});
  const [adding, setAdding] = useState<{ name: string; scope: string; copy_from: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const role = data?.roles.find((r) => r.code === code);
  useEffect(() => {
    if (role) setDraft(role.access);
  }, [role]);

  if (loading && !data) return <Spinner />;
  if (!data || !role) return null;

  const isAdminRole = role.code === 'ADMIN';
  const editable = isRole() && !isAdminRole;
  const get = (m: Module) => (isAdminRole ? { view: m.has_view, edit: m.has_edit } : draft[m.key] ?? { view: false, edit: false });
  const toggle = (m: Module, level: 'view' | 'edit', on: boolean) => {
    const cur = get(m);
    // edit needs view, and removing view removes edit
    const next = level === 'edit' ? { view: on ? m.has_view : cur.view, edit: on } : { view: on, edit: on ? cur.edit : false };
    setDraft({ ...draft, [m.key]: next });
  };
  const dirty = data.modules.some((m) => {
    const a = draft[m.key] ?? { view: false, edit: false }, b = role.access[m.key] ?? { view: false, edit: false };
    return a.view !== b.view || a.edit !== b.edit;
  });

  const save = async () => {
    setBusy(true);
    try {
      await api(`/roles/${role.code}/access`, { method: 'PUT', body: { access: draft } });
      toast(`Access saved for ${role.name}. It applies on their next action.`);
      reload();
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await api<{ code: string }>('/roles', { body: adding });
      toast('Role created');
      setAdding(null);
      setCode(r.code);
      reload();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirm(`Delete the role "${role.name}"?`)) return;
    try {
      await api(`/roles/${role.code}`, { method: 'DELETE' });
      toast('Role deleted');
      setCode('BARISTA');
      reload();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };

  const groups = [...new Set(data.modules.map((m) => m.group))];
  return (
    <>
      <Card>
        <div className="stack" style={{ gap: '.75rem' }}>
          <div className="entry-head">
            <div className="site"><Select value={code} aria-label="Role" onChange={(e) => setCode(e.target.value)} options={data.roles.map((r) => ({ value: r.code, label: `${r.name}${r.built_in ? '' : ' (custom)'}` }))} /></div>
            {isRole() && <button className="btn btn-ghost btn-sm" onClick={() => { setErr(''); setAdding({ name: '', scope: 'SITES', copy_from: role.code }); }}><Icon name="plus" size={15} /> New role</button>}
            {isRole() && !role.built_in && <button className="btn btn-ghost btn-sm" style={{ color: 'var(--red)' }} onClick={remove}>Delete role</button>}
          </div>
          <p className="muted small">
            {role.user_count} active user(s) · Can see: {SCOPE_LABEL[role.scope]}
            {isAdminRole ? ' · Admin always has full access.' : ''}
            {!role.built_in ? ' · Custom roles cannot be approval stages in the indent chain.' : ''}
          </p>
          <div className="sheet">
            {groups.map((g) => (
              <div key={g}>
                <div className="access-group">{g}</div>
                {data.modules.filter((m) => m.group === g).map((m) => {
                  const a = get(m);
                  return (
                    <div key={m.key} className="sheet-row access-row">
                      <div className="sheet-item">{m.label}</div>
                      <div className="access-check">{m.has_view && <label className="check"><input type="checkbox" checked={a.view} disabled={!editable} aria-label={`${m.label} view`} onChange={(e) => toggle(m, 'view', e.target.checked)} /> View</label>}</div>
                      <div className="access-check">{m.has_edit && <label className="check"><input type="checkbox" checked={a.edit} disabled={!editable} aria-label={`${m.label} edit`} onChange={(e) => toggle(m, 'edit', e.target.checked)} /> Edit</label>}</div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </Card>
      {editable && (
        <div className="action-bar">
          <span className="muted small grow">{dirty ? `Changes to ${role.name} not saved yet` : `Access for ${role.name}`}</span>
          <button className="btn" disabled={busy || !dirty} onClick={save}>{busy ? 'Saving…' : 'Save access'}</button>
        </div>
      )}
      <Modal open={!!adding} onClose={() => setAdding(null)} title="New role"
        footer={<><button className="btn btn-ghost" onClick={() => setAdding(null)}>Cancel</button><button className="btn" disabled={busy} onClick={create}>Create role</button></>}>
        <ErrorBox>{err}</ErrorBox>
        {adding && (
          <div className="form-grid">
            <Field label="Role name" required><Input value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} placeholder="e.g. Store Keeper" /></Field>
            <Field label="Can see"><Select value={adding.scope} onChange={(e) => setAdding({ ...adding, scope: e.target.value })} options={SCOPES} /></Field>
            <Field label="Start with access from"><Select value={adding.copy_from} placeholder="No access" onChange={(e) => setAdding({ ...adding, copy_from: e.target.value })} options={data.roles.filter((r) => r.code !== 'ADMIN').map((r) => ({ value: r.code, label: r.name }))} /></Field>
          </div>
        )}
      </Modal>
    </>
  );
}
