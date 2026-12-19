import { Router, type Request } from 'express';
import { randomInt } from 'node:crypto';
import type { PoolClient } from 'pg';
import bcrypt from 'bcryptjs';
import { crudRouter } from '../lib/crud.js';
import { canAccessSite, need, siteSources, type AuthUser } from '../lib/auth.js';
import { q, one, tx } from '../lib/db.js';
import { bad, forbidden, notFound, num, str } from '../lib/http.js';
import { ADD_STAFF_IN_USERS, isLitre, looksLikeMilk } from '../lib/masterData.js';

/** People limited to a region or to sites can only change sites inside it (an Ops Head cannot edit another region) */
async function siteGuard(req: Request, body: any, id?: string) {
  if (req.user.siteIds === null) return;
  if (id && !req.user.siteIds.includes(Number(id))) throw forbidden('This site is outside your area');
  const region = body?.region_id;
  if (region !== undefined && region !== null && region !== '' && Number(region) !== req.user.region_id) throw forbidden('You can only use your own region');
}

async function deploymentGuard(req: Request, body: any, id?: string) {
  if (req.user.siteIds === null) return;
  if (body?.site_id !== undefined && body.site_id !== '' && !canAccessSite(req.user, Number(body.site_id))) throw forbidden('That site is outside your area');
  if (id) {
    const row = await one<{ site_id: number }>('SELECT site_id FROM deployments WHERE id=$1', [id]);
    if (row && !canAccessSite(req.user, row.site_id)) throw forbidden('This deployment is at a site outside your area');
  }
}

/** Milk is ordered in litres and millilitres, so a milk product has to be measured in litres */
async function itemGuard(_req: Request, body: any, id?: string) {
  if (!id && body && body.is_milk === undefined) body.is_milk = await looksLikeMilk(undefined, body.name, body.uom, body.category_id);
  if (body?.is_milk && body.uom !== undefined && !isLitre(body.uom)) throw bad('A milk product must use litres (LTR) as its unit');
}

/** Replaces the lists of products a vendor supplies and sites they deliver to */
async function saveVendorLists(c: PoolClient, vendorId: number, body: any) {
  for (const [key, table, col] of [['item_ids', 'vendor_items', 'item_id'], ['site_ids', 'vendor_sites', 'site_id']]) {
    if (!Array.isArray(body[key])) continue;
    const ids = [...new Set(body[key].map(Number).filter(Boolean))];
    await c.query(`DELETE FROM ${table} WHERE vendor_id=$1 AND NOT (${col} = ANY($2))`, [vendorId, ids]);
    await c.query(`INSERT INTO ${table}(vendor_id, ${col}) SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING`, [vendorId, ids]);
  }
}

const r = Router();

r.use('/regions', crudRouter({
  table: 'regions', columns: ['name', 'code', 'active'], required: ['name'], search: ['t.name', 't.code'],
  orderBy: 't.name', module: 'regions',
}));

r.use('/clients', crudRouter({
  table: 'clients',
  columns: ['code', 'name', 'region_id', 'gstin', 'contact_person', 'phone', 'email', 'billing_address', 'payment_terms_days', 'payment_term_id', 'credit_limit', 'active'],
  required: ['code', 'name'],
  select: `SELECT t.*, r.name region_name, pt.name payment_term_name, COALESCE(pt.days, t.payment_terms_days) terms_days,
                  (SELECT COUNT(*)::int FROM sites s WHERE s.client_id=t.id AND s.active) site_count
           FROM clients t LEFT JOIN regions r ON r.id=t.region_id LEFT JOIN payment_terms pt ON pt.id=t.payment_term_id`,
  search: ['t.name', 't.code', 't.contact_person'], filters: { region_id: 't.region_id' },
  orderBy: 't.name', module: 'customers',
}));

r.use('/sites', crudRouter({
  table: 'sites',
  columns: ['code', 'name', 'client_id', 'region_id', 'address', 'city', 'contact_phone', 'opening_time', 'active'],
  required: ['code', 'name', 'client_id', 'region_id'],
  select: `SELECT t.*, c.name client_name, r.name region_name FROM sites t
           JOIN clients c ON c.id=t.client_id JOIN regions r ON r.id=t.region_id`,
  search: ['t.name', 't.code', 't.city', 'c.name'], filters: { client_id: 't.client_id', region_id: 't.region_id' },
  orderBy: 'c.name, t.name', module: 'sites', siteColumn: 't.id', guard: siteGuard,
}));

r.use('/warehouses', crudRouter({
  table: 'warehouses', columns: ['code', 'name', 'region_id', 'address', 'active'], required: ['code', 'name'],
  select: 'SELECT t.*, r.name region_name FROM warehouses t LEFT JOIN regions r ON r.id=t.region_id',
  orderBy: 't.name', module: 'warehouses',
}));

r.use('/items', crudRouter({
  table: 'items',
  columns: ['code', 'name', 'category', 'uom', 'hsn_code', 'gst_rate', 'mrp', 'min_order_qty', 'reorder_level', 'wh_reorder_level',
    'std_purchase_rate', 'std_sale_rate', 'shelf_life_days', 'category_id', 'is_milk', 'active'],
  required: ['code', 'name', 'category', 'uom', 'category_id'],
  select: `SELECT t.*, ic.name category_name, ic.route, gt.name goods_type_name FROM items t
           LEFT JOIN item_categories ic ON ic.id=t.category_id LEFT JOIN goods_types gt ON gt.code=t.category`,
  search: ['t.name', 't.code'], filters: { category: 't.category' }, orderBy: 't.category, t.name', module: 'items', guard: itemGuard,
}));

r.use('/goods-types', crudRouter({
  table: 'goods_types', columns: ['code', 'name', 'active'], required: ['code', 'name'],
  select: 'SELECT t.*, (SELECT COUNT(*)::int FROM items i WHERE i.category=t.code) item_count FROM goods_types t',
  search: ['t.code', 't.name'], orderBy: 't.name', module: 'items',
}));

r.use('/units', crudRouter({
  table: 'units', columns: ['code', 'name', 'active'], required: ['code', 'name'],
  select: 'SELECT t.*, (SELECT COUNT(*)::int FROM items i WHERE i.uom=t.code) item_count FROM units t',
  search: ['t.code', 't.name'], orderBy: 't.code', module: 'items',
}));

r.use('/item-categories', crudRouter({
  table: 'item_categories', columns: ['name', 'route', 'active'], required: ['name', 'route'],
  select: 'SELECT t.*, (SELECT COUNT(*)::int FROM items i WHERE i.category_id=t.id) item_count FROM item_categories t',
  search: ['t.name'], orderBy: 't.name', module: 'items',
}));

r.use('/payment-terms', crudRouter({
  table: 'payment_terms', columns: ['name', 'days', 'notes', 'active'], required: ['name', 'days'],
  select: 'SELECT t.*, (SELECT COUNT(*)::int FROM clients c WHERE c.payment_term_id=t.id) customer_count FROM payment_terms t',
  search: ['t.name'], orderBy: 't.days, t.name', module: 'payment_terms',
}));

r.use('/vendors', crudRouter({
  table: 'vendors',
  columns: ['code', 'name', 'vendor_type', 'gstin', 'contact_person', 'phone', 'email', 'address', 'payment_terms_days',
    'payment_terms_text', 'lead_time_days', 'bank_details', 'active'],
  required: ['code', 'name'], search: ['t.name', 't.code', 't.contact_person'], filters: { vendor_type: 't.vendor_type' },
  select: `SELECT t.*, p.item_ids, p.item_names, st.site_ids, st.site_names FROM vendors t LEFT JOIN LATERAL (
             SELECT COALESCE(array_agg(i.id ORDER BY i.name), '{}') item_ids, string_agg(i.name, ', ' ORDER BY i.name) item_names
             FROM vendor_items vi JOIN items i ON i.id=vi.item_id WHERE vi.vendor_id=t.id) p ON TRUE
           LEFT JOIN LATERAL (
             SELECT COALESCE(array_agg(s.id ORDER BY s.code), '{}') site_ids, string_agg(s.code || ' - ' || s.name, ', ' ORDER BY s.code) site_names
             FROM vendor_sites vs JOIN sites s ON s.id=vs.site_id WHERE vs.vendor_id=t.id) st ON TRUE`,
  orderBy: 't.name', module: 'vendors', saved: saveVendorLists,
}));

r.use('/vendor-rates', crudRouter({
  table: 'vendor_item_rates', columns: ['vendor_id', 'item_id', 'rate', 'min_order_qty', 'effective_from'],
  required: ['vendor_id', 'item_id', 'rate'],
  select: `SELECT t.*, v.name vendor_name, i.name item_name, i.uom, i.category FROM vendor_item_rates t
           JOIN vendors v ON v.id=t.vendor_id JOIN items i ON i.id=t.item_id`,
  search: ['v.name', 'i.name'], filters: { vendor_id: 't.vendor_id', item_id: 't.item_id' },
  orderBy: 'v.name, i.name, t.effective_from DESC', module: 'vendor_rates',
}));

r.use('/client-rates', crudRouter({
  table: 'client_item_rates', columns: ['client_id', 'item_id', 'rate', 'effective_from'],
  required: ['client_id', 'item_id', 'rate'],
  select: `SELECT t.*, c.name client_name, i.name item_name, i.uom, i.category, i.std_purchase_rate FROM client_item_rates t
           JOIN clients c ON c.id=t.client_id JOIN items i ON i.id=t.item_id`,
  search: ['c.name', 'i.name'], filters: { client_id: 't.client_id', item_id: 't.item_id' },
  orderBy: 'c.name, i.name, t.effective_from DESC', module: 'customer_rates',
}));

r.use('/employees', crudRouter({
  table: 'employees', columns: ['code', 'name', 'designation', 'phone', 'email', 'joining_date', 'monthly_salary', 'room_rent', 'reports_to', 'active'],
  required: ['code', 'name'],
  select: `SELECT t.*, d.site_id current_site_id, d.site_names current_site_name, d.site_count current_site_count, d.shift current_shift,
                  lu.id login_user_id, COALESCE(lu.username, lu.email) login_name, lu.active login_active, lu.must_change_password login_pending, rt.name reports_to_name
           FROM employees t LEFT JOIN users lu ON lu.employee_id=t.id LEFT JOIN employees rt ON rt.id=t.reports_to
           LEFT JOIN LATERAL (SELECT MIN(d.site_id) site_id, COUNT(*)::int site_count, MIN(d.shift) shift, string_agg(s.name, ', ' ORDER BY s.name) site_names
             FROM deployments d JOIN sites s ON s.id=d.site_id
             WHERE d.employee_id=t.id AND d.from_date<=CURRENT_DATE AND (d.to_date IS NULL OR d.to_date>=CURRENT_DATE)) d ON TRUE`,
  search: ['t.name', 't.code', 't.phone', 'd.site_names'], filters: { designation: 't.designation' },
  orderBy: 't.name', module: 'employees', noCreate: ADD_STAFF_IN_USERS,
}));

/** Deploy one employee to several sites at once (a supervisor covering many sites); one deployment row per site */
r.post('/deployments', need('deployments'), async (req, res) => {
  const employeeId = num(req.body.employee_id);
  const siteIds: number[] = (Array.isArray(req.body.site_ids) ? req.body.site_ids : [req.body.site_id]).map(Number).filter(Boolean);
  const fromDate = String(req.body.from_date ?? '');
  if (!employeeId) throw bad('employee is required');
  if (!siteIds.length) throw bad('Choose at least one site');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) throw bad('from date is required');
  const toDate = req.body.to_date || null;
  if (toDate && toDate < fromDate) throw bad('The end date is before the start date');
  for (const s of siteIds) await deploymentGuard(req, { site_id: s });
  const out = await tx(async (c) => {
    const created: number[] = [];
    const skipped: string[] = [];
    for (const s of siteIds) {
      // already deployed there for an overlapping period: leave it as it is
      const clash = await one<{ name: string }>(
        `SELECT si.name FROM deployments d JOIN sites si ON si.id=d.site_id WHERE d.employee_id=$1 AND d.site_id=$2
           AND d.from_date <= COALESCE($4::date, 'infinity'::date) AND COALESCE(d.to_date, 'infinity'::date) >= $3::date`,
        [employeeId, s, fromDate, toDate], c);
      if (clash) { skipped.push(clash.name); continue; }
      const row = await one<{ id: number }>(
        'INSERT INTO deployments(employee_id, site_id, from_date, to_date, shift, notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [employeeId, s, fromDate, toDate, req.body.shift || 'GENERAL', req.body.notes || null], c);
      created.push(row!.id);
    }
    return { created, skipped };
  });
  res.status(201).json({ id: out.created[0], ...out });
});

r.use('/deployments', crudRouter({
  table: 'deployments', columns: ['employee_id', 'site_id', 'from_date', 'to_date', 'shift', 'notes'],
  required: ['employee_id', 'site_id', 'from_date'],
  select: `SELECT t.*, e.name employee_name, e.code employee_code, e.designation, s.name site_name, c.name client_name
           FROM deployments t JOIN employees e ON e.id=t.employee_id JOIN sites s ON s.id=t.site_id JOIN clients c ON c.id=s.client_id`,
  search: ['e.name', 's.name', 'c.name'], filters: { employee_id: 't.employee_id', site_id: 't.site_id' },
  orderBy: 't.from_date DESC', module: 'deployments', siteColumn: 't.site_id', guard: deploymentGuard,
}));

/* ---- site item settings (par / reorder overrides) ---- */
r.get('/site-item-settings', async (req, res) => {
  const siteId = num(req.query.site_id);
  if (!siteId) throw bad('site_id is required');
  res.json(await q(
    `SELECT i.id item_id, i.code, i.name, i.uom, i.category, i.reorder_level default_reorder_level,
            sis.reorder_level, sis.max_level
     FROM items i LEFT JOIN site_item_settings sis ON sis.item_id=i.id AND sis.site_id=$1
     WHERE i.active ORDER BY i.category, i.name`, [siteId]));
});
r.put('/site-item-settings', need('site_levels'), async (req, res) => {
  const siteId = num(req.body.site_id);
  if (!siteId || !Array.isArray(req.body.lines)) throw bad('site_id and lines are required');
  await tx(async (c) => {
    for (const l of req.body.lines) {
      if (l.reorder_level == null && l.max_level == null) {
        await c.query('DELETE FROM site_item_settings WHERE site_id=$1 AND item_id=$2', [siteId, l.item_id]);
      } else {
        await c.query(
          `INSERT INTO site_item_settings(site_id,item_id,reorder_level,max_level) VALUES ($1,$2,$3,$4)
           ON CONFLICT (site_id,item_id) DO UPDATE SET reorder_level=EXCLUDED.reorder_level, max_level=EXCLUDED.max_level`,
          [siteId, l.item_id, l.reorder_level ?? null, l.max_level ?? null]);
      }
    }
  });
  res.json({ ok: true });
});

/* ---- users ---- */
r.get('/users', async (_req, res) => {
  const users = await q<any>(
    `SELECT u.id, COALESCE(e.name, u.name) name, u.name account_name, u.email, u.username, u.must_change_password, u.role, u.region_id, u.vendor_id, u.employee_id, u.active, u.created_at,
            r.name region_name, v.name vendor_name, ro.name role_name, ro.scope role_scope, e.name employee_name, e.code employee_code, e.reports_to,
            COALESCE(array_agg(us.site_id) FILTER (WHERE us.site_id IS NOT NULL), '{}') site_ids
     FROM users u LEFT JOIN regions r ON r.id=u.region_id LEFT JOIN vendors v ON v.id=u.vendor_id
     JOIN roles ro ON ro.code=u.role LEFT JOIN employees e ON e.id=u.employee_id
     LEFT JOIN user_sites us ON us.user_id=u.id GROUP BY u.id, r.name, v.name, ro.name, ro.scope, e.name, e.code, e.reports_to ORDER BY ro.name, u.name`);
  // sites they also reach without being assigned: where their employee is deployed today, and below them in the hierarchy map
  await Promise.all(users.filter((u) => u.role_scope === 'SITES').map(async (u) => {
    const from = await siteSources(u.id, u.employee_id);
    u.deployed_site_ids = [...new Set(from.filter((x) => x.source === 'DEPLOYED').map((x) => x.site_id))];
    u.hierarchy_site_ids = [...new Set(from.filter((x) => x.source === 'HIERARCHY').map((x) => x.site_id))];
  }));
  res.json(users);
});

const USERNAME = /^[a-z0-9._-]{3,40}$/;
const MIN_PASSWORD = 8;

/** A readable one-time password (no look-alike characters); the person replaces it at first sign-in */
function tempPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 10; i++) s += chars[randomInt(chars.length)];
  return s;
}

/** otherwise someone trusted with Users could make themselves, or take over, an admin */
async function guardAdmin(by: AuthUser, id: number | null, role?: string) {
  if (by.role === 'ADMIN') return;
  const target = id ? await one<{ role: string }>('SELECT role FROM users WHERE id=$1', [id]) : undefined;
  if (role === 'ADMIN' || target?.role === 'ADMIN') throw forbidden('Only an admin can manage admin accounts');
}

const ROLE_FOR_DESIGNATION: Record<string, string> = {
  'Site Manager': 'MANAGER', Supervisor: 'SUPERVISOR', 'Ops Head': 'OPS_HEAD', 'SCM Manager': 'SCM', 'Warehouse Executive': 'WAREHOUSE_EXEC', Barista: 'BARISTA',
};

/** The employee record that goes with a new login. A blank code takes the next EMP number, a blank designation follows the role. */
async function createEmployee(c: PoolClient, name: string, role: string, email: string | null | undefined, e: any) {
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('employee_code'))`); // two people adding staff at once must not get the same number
  let code = str(e?.code);
  if (code) {
    if (await one('SELECT 1 FROM employees WHERE lower(code)=lower($1)', [code], c)) throw bad(`Employee code ${code} is already used`);
  } else {
    const last = await one<{ digits: string }>(
      `SELECT substring(code FROM 4) digits FROM employees WHERE code ~ '^EMP[0-9]{1,9}$' ORDER BY substring(code FROM 4)::int DESC LIMIT 1`, [], c);
    code = 'EMP' + String(Number(last?.digits ?? 0) + 1).padStart(last?.digits.length ?? 3, '0');
  }
  const designation = str(e?.designation) ?? Object.keys(ROLE_FOR_DESIGNATION).find((d) => ROLE_FOR_DESIGNATION[d] === role)
    ?? (await one<{ name: string }>('SELECT name FROM roles WHERE code=$1', [role], c))?.name ?? 'Barista';
  return (await one<{ id: number; code: string }>(
    `INSERT INTO employees(code, name, designation, phone, email, joining_date, monthly_salary, room_rent, reports_to)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, code`,
    [code, name, designation, str(e?.phone) ?? null, email ?? null, e?.joining_date || null, num(e?.monthly_salary) ?? null, num(e?.room_rent) ?? 0, num(e?.reports_to) ?? null], c))!;
}

/** Roles at the top, or outside the staff, who report to nobody; everyone else must say who they report to */
export const NO_MANAGER = ['ADMIN', 'VENDOR', 'OPS_HEAD', 'CBO'];

async function saveUser(id: number | null, b: any, by: AuthUser) {
  await guardAdmin(by, id, b.role);
  if (id === by.id && (b.active === false || (b.role !== undefined && b.role !== by.role))) throw bad('You cannot disable your own account or change your own role');
  const email = b.email === undefined ? undefined : str(b.email)?.toLowerCase() ?? null;
  let username = b.username === undefined ? undefined : str(b.username)?.toLowerCase() ?? null;
  if (username && !USERNAME.test(username)) throw bad('Username can use letters, numbers, dot, dash and underscore (3 to 40 characters)');
  if (email && !/^[^@\s]+@[^@\s]+$/.test(email)) throw bad('Enter a valid email address');
  const before = id ? await one<{ role: string; employee_id: number | null }>('SELECT role, employee_id FROM users WHERE id=$1', [id]) : undefined;
  if (id && !before) throw notFound('User');
  // everyone who signs in is staff with an employee record, except vendors
  const role = b.role ?? before?.role;
  const addEmployee = role !== 'VENDOR' && (b.employee_id === 'new' || (!id && !num(b.employee_id)));
  if (email === null && username === null && !addEmployee) throw bad('Give the user a username or an email to sign in with');
  let employeeId = b.employee_id === undefined ? undefined : b.employee_id === 'new' ? null : num(b.employee_id) ?? null;
  let name = str(b.name);
  if (!name && employeeId) name = (await one<{ name: string }>('SELECT name FROM employees WHERE id=$1', [employeeId]))?.name;
  if (employeeId) {
    const taken = await one<{ login: string }>('SELECT COALESCE(username, email) login FROM users WHERE employee_id=$1 AND id IS DISTINCT FROM $2', [employeeId, id]);
    if (taken) throw bad(`That employee already has a login: ${taken.login}`);
  }
  // who they report to is kept on their employee record; their milk indents go to that person for approval
  const reportsTo = b.reports_to === undefined ? undefined : num(b.reports_to) ?? null;
  const linked = addEmployee ? 'new' : employeeId === undefined ? before?.employee_id ?? null : employeeId;
  if (linked && role && !NO_MANAGER.includes(role)) {
    const has = reportsTo !== undefined ? reportsTo : addEmployee ? num(b.employee?.reports_to) ?? null
      : (await one<{ reports_to: number | null }>('SELECT reports_to FROM employees WHERE id=$1', [linked]))?.reports_to ?? null;
    if (!has && (reportsTo !== undefined || addEmployee)) throw bad('Choose who they report to');
  }
  if (reportsTo && linked && linked !== 'new' && reportsTo === linked) throw bad('A person cannot report to themselves');
  return tx(async (c) => {
    let userId = id;
    if (reportsTo !== undefined && linked && linked !== 'new') await c.query('UPDATE employees SET reports_to=$2 WHERE id=$1 AND reports_to IS DISTINCT FROM $2', [linked, reportsTo]);
    if (addEmployee) {
      if (!name || !role) throw bad('Name and role are required');
      const e = await createEmployee(c, name, role, email, { ...b.employee, reports_to: reportsTo ?? b.employee?.reports_to });
      employeeId = e.id;
      // staff without an email sign in with their employee code
      if (!email && !username) {
        username = e.code.toLowerCase().replace(/[^a-z0-9._-]/g, '');
        if (username.length < 3 || (await one('SELECT 1 FROM users WHERE lower(username)=$1', [username], c))) username = `emp-${e.id}`;
      }
    } else if (str(b.name) && before?.employee_id && (employeeId === undefined || employeeId === before.employee_id)) {
      // one person, one name: renaming the login renames the employee
      await c.query('UPDATE employees SET name=$2 WHERE id=$1 AND name<>$2', [before.employee_id, name]);
    }
    const fields: Record<string, unknown> = {
      name, email, username, role: b.role, region_id: b.region_id || null,
      vendor_id: b.vendor_id || null, employee_id: employeeId, active: id ? (b.active === undefined ? undefined : !!b.active) : b.active ?? true,
    };
    if (b.password) {
      if (String(b.password).length < MIN_PASSWORD) throw bad(`Password must be at least ${MIN_PASSWORD} characters`);
      fields.password_hash = await bcrypt.hash(String(b.password), 10);
      // a password set by someone else is temporary, and their old sessions end
      if (id !== by.id) {
        fields.must_change_password = true;
      }
    }
    if (!id) {
      if (!name || !b.role || !b.password || (!email && !username)) throw bad('Name, role, a username or email, and a password are required');
      const keys = Object.keys(fields).filter((k) => fields[k] !== undefined);
      const row = await one<{ id: number }>(
        `INSERT INTO users(${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`,
        keys.map((k) => fields[k]), c);
      userId = row!.id;
    } else {
      const keys = Object.keys(fields).filter((k) => fields[k] !== undefined);
      const row = await one(`UPDATE users SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(',')} WHERE id=$${keys.length + 1} RETURNING id`,
        [...keys.map((k) => fields[k]), id], c);
      if (!row) throw notFound('User');
      // someone else set this password, so the person's existing sessions end
      if (b.password && id !== by.id) await c.query('UPDATE users SET session_version=session_version+1 WHERE id=$1', [id]);
    }
    if (Array.isArray(b.site_ids)) {
      await c.query('DELETE FROM user_sites WHERE user_id=$1', [userId]);
      for (const s of b.site_ids) await c.query('INSERT INTO user_sites(user_id,site_id) VALUES ($1,$2)', [userId, s]);
    }
    return userId!;
  });
}

r.post('/users', need('users'), async (req, res) => {
  // leave the password blank to get a one-time password to hand over
  const password = req.body.password ? undefined : tempPassword();
  const id = await saveUser(null, { ...req.body, password: req.body.password || password }, req.user);
  const made = await one<{ login: string; employee_code: string | null }>(
    'SELECT COALESCE(u.username, u.email) login, e.code employee_code FROM users u LEFT JOIN employees e ON e.id=u.employee_id WHERE u.id=$1', [id]);
  res.status(201).json({ id, password, ...made });
});
r.put('/users/:id', need('users'), async (req, res) => res.json({ id: await saveUser(Number(req.params.id), req.body, req.user) }));

r.post('/users/:id/reset-password', need('users'), async (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) throw bad('Use Change password for your own account');
  const target = await one<{ username: string | null; email: string | null }>('SELECT username, email FROM users WHERE id=$1', [id]);
  if (!target) throw notFound('User');
  await guardAdmin(req.user, id);
  const password = tempPassword();
  await q('UPDATE users SET password_hash=$2, must_change_password=TRUE, session_version=session_version+1 WHERE id=$1',
    [id, await bcrypt.hash(password, 10)]);
  res.json({ login: target.username ?? target.email, password });
});

/** One step from an employee record to a working login: username = employee code, one-time password */
r.post('/employees/:id/login', need('users'), async (req, res) => {
  const e = await one<any>('SELECT id, code, name, email, designation, active FROM employees WHERE id=$1', [req.params.id]);
  if (!e) throw notFound('Employee');
  if (!e.active) throw bad('This employee is inactive');
  const existing = await one<{ login: string }>('SELECT COALESCE(username, email) login FROM users WHERE employee_id=$1', [e.id]);
  if (existing) throw bad(`${e.name} already has a login: ${existing.login}`);
  const role = str(req.body?.role) ?? ROLE_FOR_DESIGNATION[e.designation] ?? 'BARISTA';
  let username = String(e.code).toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (username.length < 3 || (await one('SELECT 1 FROM users WHERE lower(username)=$1', [username]))) username = `emp-${e.id}`;
  const email = e.email && !(await one('SELECT 1 FROM users WHERE lower(email)=lower($1)', [e.email])) ? String(e.email).toLowerCase() : null;
  const password = tempPassword();
  const userId = await saveUser(null, { name: e.name, username, email, role, employee_id: e.id, password, active: true }, req.user);
  res.status(201).json({ user_id: userId, login: username, password, role });
});

/* ---- lookups for dropdowns (scoped) ---- */
r.get('/lookups', async (req, res) => {
  const scope = req.user.siteIds;
  const [regions, clients, sites, items, vendors, warehouses, employees] = await Promise.all([
    q('SELECT id,name FROM regions WHERE active ORDER BY name'),
    q('SELECT id,name,code,region_id FROM clients WHERE active ORDER BY name'),
    q(`SELECT s.id,s.name,s.code,s.city,s.client_id,s.region_id,c.name client_name FROM sites s JOIN clients c ON c.id=s.client_id
       WHERE s.active ${scope === null ? '' : 'AND s.id = ANY($1)'} ORDER BY s.code`, scope === null ? [] : [scope]),
    q(`SELECT i.id,i.code,i.name,i.category,i.category_id,COALESCE(ic.route,'WAREHOUSE') route,i.uom,i.min_order_qty,i.reorder_level,i.std_purchase_rate,i.std_sale_rate,i.mrp,i.gst_rate,i.is_milk
       FROM items i LEFT JOIN item_categories ic ON ic.id=i.category_id WHERE i.active ORDER BY i.category,i.name`),
    q(`SELECT v.id,v.code,v.name,v.vendor_type,v.payment_terms_days,v.lead_time_days,
              ARRAY(SELECT vi.item_id FROM vendor_items vi WHERE vi.vendor_id=v.id) item_ids,
              ARRAY(SELECT vs.site_id FROM vendor_sites vs WHERE vs.vendor_id=v.id) site_ids FROM vendors v WHERE v.active ORDER BY v.name`),
    q('SELECT id,code,name FROM warehouses WHERE active ORDER BY name'),
    q('SELECT id,code,name,designation FROM employees WHERE active ORDER BY name'),
  ]);
  const [goods_types, units, item_categories, payment_terms] = await Promise.all([
    q('SELECT code,name FROM goods_types WHERE active ORDER BY name'),
    q('SELECT code,name FROM units WHERE active ORDER BY code'),
    q('SELECT id,name,route FROM item_categories WHERE active ORDER BY name'),
    q('SELECT id,name,days FROM payment_terms WHERE active ORDER BY days, name'),
  ]);
  res.json({ regions, clients, sites, items, vendors, warehouses, employees, goods_types, units, item_categories, payment_terms });
});

/* ---- settings ---- */
r.get('/settings', async (_req, res) => {
  const rows = await q<{ key: string; value: unknown }>('SELECT key,value FROM app_settings');
  res.json(Object.fromEntries(rows.map((x) => [x.key, x.value])));
});
r.put('/settings', need('settings'), async (req, res) => {
  for (const [k, v] of Object.entries(req.body ?? {}))
    await q('INSERT INTO app_settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value', [k, JSON.stringify(v)]);
  res.json({ ok: true });
});

export default r;
