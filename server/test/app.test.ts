/**
 * End-to-end checks of the API against a throwaway local database:  npm test
 * Uses the DATABASE_URL server with "_test" added to the database name, and refuses anything that is not on this machine.
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = new URL(process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/freshmakers');
if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Tests only run against a database on this machine');
if (!url.pathname.endsWith('_test')) url.pathname += '_test';
const PASSWORD = 'Test-admin-1';
Object.assign(process.env, { DATABASE_URL: url.href, PORT: '4099', LOG_LEVEL: 'error', FRESH_ADMIN_PASSWORD: PASSWORD, FRESH_ADMIN_TEMPORARY: 'false' });

const BASE = 'http://127.0.0.1:4099/api';
let admin = '';
/** an employee with no login whom test staff report to, so their milk still goes to any Ops Head */
let boss = 0;
let db: pg.Client;

async function call(path: string, { token = admin, body, method }: { token?: string; body?: unknown; method?: string } = {}) {
  const res = await fetch(BASE + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, headers: res.headers, data: (await res.json()) as any };
}
const signIn = async (login: string, password: string) => (await call('/auth/login', { token: '', body: { login, password } })).data.token as string;
async function makeUser(role: string, scope: object) {
  const username = `${role.toLowerCase()}_t`;
  const made = await call('/users', { body: { name: username, username, role, password: 'Temp-pass-1', reports_to: boss, ...scope } });
  if (made.status === 409) return signIn(username, 'Test-pass-2'); // made by an earlier test
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const first = await signIn(username, 'Temp-pass-1');
  return (await call('/auth/change-password', { token: first, body: { current: 'Temp-pass-1', next: 'Test-pass-2' } })).data.token as string;
}
const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + n * 864e5));

before(async () => {
  const name = url.pathname.slice(1);
  const root = new pg.Client({ connectionString: Object.assign(new URL(url.href), { pathname: '/postgres' }).href });
  await root.connect();
  await root.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await root.query(`CREATE DATABASE "${name}"`);
  await root.end();
  for (const cmd of ['npm run db:migrate', 'npm run db:migrate', 'npm run db:fresh -- --yes']) execSync(cmd, { stdio: 'pipe' }); // migrations must be repeatable
  await import('../src/index.js');
  db = new pg.Client({ connectionString: url.href });
  await db.connect();
  for (let i = 0; i < 50; i++) if (await fetch(`${BASE}/health`).then((r) => r.ok, () => false)) break; else await new Promise((r) => setTimeout(r, 100));
  admin = await signIn('admin', PASSWORD);
  boss = (await db.query(`SELECT id FROM employees WHERE code='EMP0002'`)).rows[0].id;
});
after(async () => {
  await db?.end();
  setTimeout(() => process.exit(), 200);
});

test('health, references and safe headers', async () => {
  const h = await call('/health');
  assert.equal(h.data.ok, true);
  assert.match(h.headers.get('x-request-id')!, /^[A-Z2-9]{8}$/);
  assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(h.headers.get('cache-control'), 'no-store');
  assert.equal((await call('/indents', { token: '' })).status, 401);
});

test('the database uses the date in India', async () => {
  assert.equal((await db.query('SELECT CURRENT_DATE::text d')).rows[0].d, day(0));
});

test('milk: raise, approve, receive, bill, use', async () => {
  const lk = (await call('/lookups')).data;
  const milk = lk.items.find((i: any) => i.is_milk);
  const [site, other] = lk.sites;
  const barista = await makeUser('BARISTA', { site_ids: [site.id] });
  const ops = await makeUser('OPS_HEAD', { region_id: site.region_id });
  const body = { site_id: site.id, required_date: day(1), lines: [{ item_id: milk.id, qty: 2 }] };

  assert.equal((await call('/milk/indents', { token: barista, body: { ...body, site_id: other.id } })).status, 403);
  assert.match((await call('/milk/indents', { token: barista, body: { ...body, lines: [{ item_id: milk.id, qty: 2.25 }] } })).data.error, /whole litres/, 'no ml');
  const ind = await call('/milk/indents', { token: barista, body });
  assert.equal(ind.status, 201);
  assert.equal((await call('/milk/approve', { token: barista, body: { ids: [ind.data.id] } })).status, 403);
  assert.equal((await call('/milk/approve', { token: ops, body: { ids: [ind.data.id] } })).status, 200);

  const detail = (await call(`/indents/${ind.data.id}`)).data;
  const vendor = lk.vendors.find((v: any) => v.item_ids.includes(milk.id));
  const receive = (qty: number) => call(`/indents/${ind.data.id}/receive`, { token: barista, body: { vendor_id: vendor.id, lines: [{ indent_line_id: detail.lines[0].id, qty, rate: 60 }] } });
  assert.equal((await receive(9)).status, 400, 'more than was approved');
  assert.match((await receive(1.5)).data.error, /whole litres/, 'no ml');
  assert.equal((await receive(2)).status, 201);
  assert.equal((await call(`/indents/${ind.data.id}`)).data.status, 'FULFILLED');
  const bills = (await call('/finance/vendor-bills')).data;
  assert.equal(bills[0].amount, 112, 'the agreed rate of 56 applies, not the 60 that was sent');
  const receipt = `/site-receipts/${detail.site_receipts[0]?.id ?? (await call(`/indents/${ind.data.id}`)).data.site_receipts[0].id}`;
  assert.equal((await call(receipt)).data.lines[0].rate, 56);
  assert.equal((await call(receipt, { token: barista })).data.lines[0].rate, undefined, 'site staff do not see the rate');
  assert.equal((await db.query('SELECT SUM(qty) q FROM stock_ledger WHERE site_id=$1 AND item_id=$2', [site.id, milk.id])).rows[0].q, 2);
});

test('vendors are mapped to sites, and milk is only for today and the next 7 days', async () => {
  const lk = (await call('/lookups')).data;
  const milk = lk.items.find((i: any) => i.is_milk);
  const [site, other] = lk.sites;
  const first = lk.vendors.find((v: any) => v.item_ids.includes(milk.id));
  const local = await call('/vendors', { body: { code: 'VSITE', name: 'Site Dairy', item_ids: [milk.id], site_ids: [site.id] } });
  assert.equal(local.status, 201);
  const raise = (site_id: number, n: number) => call('/milk/indents', { body: { site_id, required_date: day(n), lines: [{ item_id: milk.id, qty: 4 }] } });
  const detail = async (id: number) => (await call(`/indents/${id}`)).data;

  for (const n of [-1, 8, 30]) assert.equal((await raise(site.id, n)).status, 400);
  assert.equal((await raise(site.id, 7)).status, 201, 'a week ahead, to skip a holiday');
  // the supervisor deployed at the site shows on the list and on the indent
  const emp = (await db.query(`INSERT INTO employees(code, name, designation) VALUES ('SUP-T', 'Sita Supervisor', 'Supervisor') RETURNING id`)).rows[0].id;
  await db.query('INSERT INTO deployments(employee_id, site_id, from_date) VALUES ($1, $2, CURRENT_DATE)', [emp, site.id]);
  const week = (await call(`/milk/indents?site_id=${site.id}&from=${day(7)}&to=${day(7)}`)).data[0];
  assert.match(week.supervisor_name, /Sita Supervisor/);
  assert.match((await detail(week.id)).supervisor_name, /Sita Supervisor/);
  assert.equal((await raise(site.id, 0)).status, 201);
  const general = (item_id: number, n: number) => call('/indents', { body: { site_id: site.id, required_date: day(n), lines: [{ item_id, qty_requested: 1 }] } });
  assert.equal((await general(lk.items.find((i: any) => !i.is_milk).id, 5)).status, 201, 'other products keep every date');
  assert.equal((await general(milk.id, 9)).status, 400);

  const here = await detail((await raise(site.id, 1)).data.id);
  const there = await detail((await raise(other.id, 1)).data.id);
  assert.equal(here.vendor_id, local.data.id, 'the vendor mapped to the site is filled in');
  assert.equal(there.vendor_id, first.id, 'the other vendor does not deliver there');
  assert.equal(JSON.stringify(here).includes('vendor_rate'), false);

  const receive = (ind: any, vendor_id: number, rate?: number) => call(`/indents/${ind.id}/receive`, { body: { vendor_id, lines: [{ indent_line_id: ind.lines[0].id, qty: 4, rate }] } });
  assert.match((await receive(there, local.data.id, 50)).data.error, /does not deliver to/);
  assert.equal(here.lines[0].agreed_since?.[local.data.id], undefined);
  assert.equal((await receive(here, local.data.id, 50)).status, 201);
  assert.equal((await call('/finance/vendor-bills')).data.find((b: any) => b.vendor_id === local.data.id).amount, 200, 'no agreed rate, so the bill rate is used');

  const otherMilk = await call('/items', { body: { code: 'MILK-B', name: 'Milk Blue', category: 'SUPPLY', category_id: milk.category_id, uom: 'LTR', is_milk: true } });
  const raiseOther = (site_id: number) => call('/milk/indents', { body: { site_id, required_date: day(1), lines: [{ item_id: otherMilk.data.id, qty: 1 }] } });
  assert.match((await raiseOther(site.id)).data.error, /does not supply Milk Blue/);
  assert.equal((await raiseOther(other.id)).status, 201, 'no vendor is mapped to that site, so any milk is allowed');

  // mapping a vendor after the indent was raised still fills them in on the GRN
  await db.query('UPDATE indents SET vendor_id=NULL WHERE id=$1', [there.id]);
  assert.equal((await detail(there.id)).likely_vendor_id, first.id);

  // the vendor filter finds an indent with no vendor yet through the vendor mapped to its site
  const open = (await raise(site.id, 1)).data.id;
  await db.query('UPDATE indents SET vendor_id=NULL WHERE id=$1', [open]);
  const listed = async (v: number) => (await call(`/milk/indents?vendor_id=${v}`)).data.some((x: any) => x.id === open);
  assert.deepEqual([await listed(local.data.id), await listed(first.id)], [true, false]);
  await call(`/vendors/${local.data.id}`, { method: 'PUT', body: { active: false } });
});

test('buy locally: an approved milk indent, then the ordinary site GRN', async () => {
  const lk = (await call('/lookups')).data;
  const [site, other] = lk.sites;
  const milk = lk.items.find((i: any) => i.is_milk);
  const dry = lk.items.find((i: any) => !i.is_milk);
  const local = lk.vendors.find((v: any) => v.vendor_type === 'LOCAL_MARKET');
  const regular = lk.vendors.find((v: any) => v.vendor_type === 'REGULAR');
  const sup = await makeUser('SUPERVISOR', { site_ids: [site.id] });
  const buy = (site_id: number, item_id = milk.id, token = sup) => call('/milk/indents', { token, body: { local: true, site_id, lines: [{ item_id, qty: 4 }] } });
  const stock = async () => Number((await db.query('SELECT COALESCE(SUM(qty),0) q FROM stock_ledger WHERE site_id=$1 AND item_id=$2', [site.id, milk.id])).rows[0].q);

  assert.equal((await buy(other.id)).status, 403);
  assert.equal((await buy(site.id, dry.id)).status, 400, 'milk only');
  assert.equal((await buy(site.id, milk.id, await makeUser('FINANCE'))).status, 403);
  const ind = await buy(site.id);
  assert.equal(ind.status, 201, JSON.stringify(ind.data));
  const row = (await call(`/milk/indents?status=APPROVED&from=${day(0)}&to=${day(0)}`, { token: sup })).data.find((x: any) => x.id === ind.data.id);
  assert.deepEqual([row.status, row.vendor_name], ['APPROVED', 'Local Vendor']);
  const detail = async () => (await call(`/indents/${ind.data.id}`, { token: sup })).data;
  let d = await detail();
  assert.deepEqual([d.kind, d.bought_locally, d.chain.length, d.permissions.canReceive], ['MILK', true, 0, true]);

  const receive = (line: any, more = {}) => call(`/indents/${ind.data.id}/receive`, { token: sup, body: { vendor_id: local.id, lines: [{ indent_line_id: d.lines[0].id, ...line }], ...more } });
  assert.equal((await receive({ qty: 1 })).status, 400, 'a rate is needed');
  assert.equal((await receive({ qty: 1, rate: 50 }, { vendor_id: regular.id })).status, 400, 'only from Local Vendor');
  assert.equal((await receive({ qty: 1, rate: 50 }, { payment_mode: 'BARTER' })).status, 400);
  const before = await stock();
  const paid = async (id: number) => (await db.query(`SELECT b.amount::float a, b.tax_amount::float t, COALESCE((SELECT SUM(amount) FROM vendor_payments p WHERE p.bill_id=b.id),0)::float p FROM vendor_bills b WHERE site_receipt_id=$1`, [id])).rows[0];
  const grn = await receive({ qty: 1, rate: 50 }, { payment_mode: 'UPI', notes: '  Two pouches leaking  ' });
  assert.equal(grn.status, 201, JSON.stringify(grn.data));
  assert.equal(await stock(), before + 1);
  assert.deepEqual(await paid(grn.data.id), { a: 50, t: 0, p: 50 });
  assert.equal((await detail()).status, 'PARTIAL');
  const later = await receive({ qty: 3, rate: 60 }, { payment_mode: 'CREDIT' });
  assert.deepEqual(await paid(later.data.id), { a: 180, t: 0, p: 0 });
  d = await detail();
  assert.deepEqual([d.status, d.site_receipts.length, d.site_receipts[0].vendor_name], ['FULFILLED', 2, 'Local Vendor']);
  assert.deepEqual(d.site_receipts.map((x: any) => x.notes), ['Two pouches leaking', null], 'remarks are kept, trimmed');
  assert.equal((await call(`/site-receipts/${grn.data.id}`, { token: sup })).data.notes, 'Two pouches leaking');
  const line = (await call('/reports/milk_indents?detail=true')).data.rows.find((x: any) => x.indent_no === ind.data.indent_no);
  assert.deepEqual([line.vendor, Number(line.purchase_value)], ['Local Vendor', 230]);
  assert.equal(line.applied_by, 'supervisor_t');
  assert.match(line.applied_at, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  assert.equal((await call(`/milk/indents?site_id=${site.id}`)).data.find((x: any) => x.id === ind.data.id).applied_at, line.applied_at);
});

test('buy locally, local purchases and milk indents are separate access', async () => {
  const lk = (await call('/lookups')).data;
  const site = lk.sites[0];
  const milk = lk.items.find((i: any) => i.is_milk);
  const raiser = await makeUser('MANAGER', { site_ids: [site.id] });
  const saved = (await db.query(`SELECT module, can_view, can_edit FROM role_access WHERE role='MANAGER' AND module IN ('buy_locally','local_purchases','milk_indents')`)).rows;
  const put = (access: object) => call('/roles/MANAGER/access', { method: 'PUT', body: { access } });
  const raise = async (local: boolean) => (await call('/milk/indents', { token: raiser, body: { local, site_id: site.id, required_date: day(1), submit: false, lines: [{ item_id: milk.id, qty: 1 }] } })).status;
  const history = async () => (await call('/local-purchases', { token: raiser })).status;

  assert.deepEqual([await raise(true), await raise(false), await history()], [201, 201, 200], 'the defaults');
  await put({ buy_locally: { edit: false } });
  assert.deepEqual([await raise(true), await raise(false), await history()], [403, 201, 200]);
  await put({ buy_locally: { edit: true }, local_purchases: { view: false, edit: false }, milk_indents: { view: true, edit: false } });
  assert.deepEqual([await raise(true), await raise(false), await history()], [201, 403, 403]);
  await put(Object.fromEntries(saved.map((x) => [x.module, { view: x.can_view, edit: x.can_edit }])));
});

test('the dashboard adds up indents and GRNs', async () => {
  const lk = (await call('/lookups')).data;
  const milk = lk.items.find((i: any) => i.is_milk);
  const site = lk.sites[0];
  const dash = async (more = '') => (await call(`/dashboard?site_id=${site.id}&item_id=${milk.id}${more}`)).data;
  const litresIn = (rows: any[]) => Number(rows.find((x) => x.uom === milk.uom)?.qty ?? 0);
  const a = await dash();
  const ind = (await call('/milk/indents', { body: { site_id: site.id, required_date: day(0), lines: [{ item_id: milk.id, qty: 4 }] } })).data;
  const b = await dash();
  assert.equal(litresIn(b.indent.qty), litresIn(a.indent.qty) + 4);
  assert.deepEqual([b.indent.n, b.open.n], [a.indent.n + 1, a.open.n + 1]);
  const d = (await call(`/indents/${ind.id}`)).data;
  const vendor = lk.vendors.find((v: any) => v.item_ids.includes(milk.id));
  assert.equal((await call(`/indents/${ind.id}/receive`, { body: { vendor_id: vendor.id, lines: [{ indent_line_id: d.lines[0].id, qty: 3 }], notes: 'Vendor short' } })).status, 201);
  const c = await dash();
  assert.equal(litresIn(c.grn.qty), litresIn(a.grn.qty) + 3);
  assert.equal(Math.round(c.grn.value - a.grn.value), 3 * 56);
  assert.equal(Math.round(c.indent.value - a.indent.value), 4 * 56);
  assert.equal(c.open.n, a.open.n, 'delivered short by the vendor counts as done');
  assert.equal((await dash('&category=SUPPLY')).open.n >= 0, true);

  // the milk CSV names the site, vendor and documents on every line, and adds up to the same litres
  for (const key of ['milk_consumption', 'milk_indents', 'milk_purchases', 'milk_stock', 'milk_payables', 'milk_payments']) {
    const [full, byDay] = await Promise.all([`detail=true`, 'group_by=d'].map((x) => call(`/reports/${key}?${x}`)));
    assert.equal(full.status, 200, key);
    for (const col of ['site', 'site_code', 'vendor', 'client']) assert.ok(full.data.group_by.includes(col), `${key} ${col}`);
    const m = full.data.measures.find((x: string) => /^(litres|amount)/.test(x));
    const sum = (r: any) => Math.round(r.data.rows.reduce((t: number, x: any) => t + Number(x[m] ?? 0), 0));
    assert.equal(sum(full), sum(byDay), key);
  }
  const line = (await call('/reports/milk_indents?detail=true')).data.rows.find((x: any) => x.indent_no === ind.indent_no);
  assert.deepEqual([line.site, line.vendor, line.grn_no.startsWith('SGRN'), Number(line.litres_delivered), Number(line.purchase_value)], [site.name, vendor.name, true, 3, 168]);
});

test('an admin can correct a submitted indent; others cannot', async () => {
  const lk = (await call('/lookups')).data;
  const site = lk.sites[0];
  const milk = lk.items.find((i: any) => i.is_milk);
  const milk2 = (await call('/items', { body: { code: 'MILK-C', name: 'Milk Cream', category: 'SUPPLY', category_id: milk.category_id, uom: 'LTR', is_milk: true } })).data;
  const ops = await makeUser('OPS_HEAD', { region_id: site.region_id });
  const ind = (await call('/milk/indents', { body: { site_id: site.id, required_date: day(1), lines: [{ item_id: milk.id, qty: 10 }] } })).data;
  await call('/milk/approve', { body: { ids: [ind.id] } });
  let d = (await call(`/indents/${ind.id}`)).data;
  const edit = (lines: any[], more = {}, token = admin) => call(`/indents/${ind.id}/admin`, { token, method: 'PUT', body: { required_date: day(2), notes: 'Event at site', lines, ...more } });

  assert.equal((await edit([{ id: d.lines[0].id, qty_requested: 12 }], {}, ops)).status, 403, 'only an admin');
  assert.match((await edit([{ id: d.lines[0].id, qty_requested: 12.5 }])).data.error, /whole litres/);
  const ok = await edit([{ id: d.lines[0].id, qty_requested: 12, qty_approved: 11 }, { item_id: milk2.id, qty_requested: 3 }]);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  d = (await call(`/indents/${ind.id}`)).data;
  const line = d.lines.find((l: any) => l.item_id === milk.id);
  assert.deepEqual([d.required_date, d.notes, line.qty_requested, line.qty_approved, d.lines.length, d.status], [day(2), 'Event at site', 12, 11, 2, 'APPROVED']);
  const hist = d.approvals.find((a: any) => a.action === 'EDIT');
  assert.match(hist.comment, /Needed on .* to .*requested 10 L to 12 L/);

  // once received, a product cannot be taken off, and the status follows the received litres
  const vendor = lk.vendors.find((v: any) => v.item_ids.includes(milk.id));
  assert.equal((await call(`/indents/${ind.id}/receive`, { body: { vendor_id: vendor.id, lines: [{ indent_line_id: line.id, qty: 11 }] } })).status, 201);
  assert.match((await edit(d.lines.filter((l: any) => l.item_id !== milk.id).map((l: any) => ({ id: l.id, qty_requested: 3 })))).data.error, /has been received/);
  assert.equal((await call(`/indents/${ind.id}`)).data.status, 'PARTIAL', 'Milk Cream is still to come');
  assert.equal((await edit([{ id: line.id, qty_requested: 12, qty_approved: 11 }])).status, 200, 'a product not received can be taken off');
  assert.equal((await call(`/indents/${ind.id}`)).data.status, 'FULFILLED');
  assert.equal((await call(`/indents/${ind.id}/admin`, { method: 'PUT', body: { required_date: day(2), lines: [{ item_id: lk.items.find((i: any) => !i.is_milk).id, qty_requested: 1 }, { id: line.id, qty_requested: 12 }] } })).status, 400, 'milk only');
});

test('an admin can correct a site GRN, and stock, the bill and the indent follow', async () => {
  const lk = (await call('/lookups')).data;
  const site = lk.sites[0];
  const milk = lk.items.find((i: any) => i.is_milk);
  const vendor = lk.vendors.find((v: any) => v.item_ids.includes(milk.id) && v.vendor_type === 'REGULAR');
  const ind = (await call('/milk/indents', { body: { site_id: site.id, required_date: day(0), lines: [{ item_id: milk.id, qty: 20 }] } })).data;
  await call('/milk/approve', { body: { ids: [ind.id] } });
  const d = (await call(`/indents/${ind.id}`)).data;
  const grn = (await call(`/indents/${ind.id}/receive`, { body: { vendor_id: vendor.id, lines: [{ indent_line_id: d.lines[0].id, qty: 15 }], notes: 'Vendor short' } })).data;
  const sr = (await call(`/site-receipts/${grn.id}`)).data;
  const ledger = async () => (await db.query(`SELECT SUM(qty)::float q, MAX(rate)::float r, MAX(txn_date)::text d FROM stock_ledger WHERE ref_type='SITE_GRN' AND ref_id=$1`, [grn.id])).rows[0];
  const bill = async () => (await db.query(`SELECT amount::float a, tax_amount::float t, bill_date::text d, (SELECT SUM(qty)::float FROM vendor_bill_lines WHERE bill_id=b.id) q FROM vendor_bills b WHERE site_receipt_id=$1`, [grn.id])).rows[0];
  const before = await bill();
  const edit = (body: any, token = admin) => call(`/site-receipts/${grn.id}`, { token, method: 'PUT', body });
  const sup = await makeUser('SUPERVISOR', { site_ids: [site.id] });

  assert.equal((await edit({ lines: [{ id: sr.lines[0].id, qty: 20 }] }, sup)).status, 403, 'only an admin');
  assert.match((await edit({ lines: [{ id: sr.lines[0].id, qty: 20.5 }] })).data.error, /whole litres/);
  assert.match((await edit({ lines: [{ id: sr.lines[0].id, qty: 40 }] })).data.error, /more than the indent allows/);
  assert.match((await edit({ lines: [{ id: sr.lines[0].id, qty: 0 }] })).data.error, /at least one/);
  const ok = await edit({ receipt_date: day(-1), bill_no: 'INV-77', notes: 'Recounted', lines: [{ id: sr.lines[0].id, qty: 20, rate: 58 }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual(await ledger(), { q: 20, r: 58, d: day(-1) });
  const after = await bill();
  assert.deepEqual([after.a, after.q, after.d], [1160, 20, day(-1)]);
  assert.equal(Math.round((after.t / after.a) * 1000), Math.round((before.t / before.a) * 1000), 'GST at the same rate');
  const x = (await call(`/indents/${ind.id}`)).data;
  assert.deepEqual([x.lines[0].qty_fulfilled, x.status], [20, 'FULFILLED']);
  const again = (await call(`/site-receipts/${grn.id}`)).data;
  assert.deepEqual([again.bill_no, again.notes, again.receipt_date], ['INV-77', 'Recounted', day(-1)]);
  assert.ok((await db.query(`SELECT 1 FROM audit_log WHERE entity='site_receipt_lines' AND action='UPDATE' AND user_id IS NOT NULL`)).rowCount, 'the change is in the audit log');

  // the report shows the rate on the GRN, and the lowest to highest when rows differ
  const rows = (await call(`/reports/milk_indents?detail=true&from=${day(-1)}&to=${day(1)}`)).data.rows.filter((r: any) => r.indent_no === ind.indent_no);
  assert.equal(rows[0].purchase_rate, '58.00');
  assert.equal((await call('/reports/milk_indents')).data.measures.includes('avg_purchase_rate'), false);
});

test('milk saved with ml is cut back to whole litres by the migration, with stock and bills', async () => {
  const lk = (await call('/lookups')).data;
  const site = lk.sites[0];
  const milk = lk.items.find((i: any) => i.is_milk);
  const vendor = lk.vendors.find((v: any) => v.item_ids.includes(milk.id) && v.vendor_type === 'REGULAR');
  const ind = (await call('/milk/indents', { body: { site_id: site.id, required_date: day(0), lines: [{ item_id: milk.id, qty: 55 }] } })).data;
  await call('/milk/approve', { body: { ids: [ind.id] } });
  const d = (await call(`/indents/${ind.id}`)).data;
  const grn = (await call(`/indents/${ind.id}/receive`, { body: { vendor_id: vendor.id, lines: [{ indent_line_id: d.lines[0].id, qty: 55 }] } })).data;
  // as typed before: 55 in litres and 55 in ml
  await db.query(`UPDATE site_receipt_lines SET qty=55.055 WHERE receipt_id=$1`, [grn.id]);
  await db.query(`UPDATE stock_ledger SET qty=55.055 WHERE ref_type='SITE_GRN' AND ref_id=$1`, [grn.id]);
  await db.query(`UPDATE vendor_bill_lines l SET qty=55.055, amount=55.055*l.rate FROM vendor_bills b WHERE b.id=l.bill_id AND b.site_receipt_id=$1`, [grn.id]);
  await db.query(`UPDATE indent_lines SET qty_fulfilled=55.055 WHERE indent_id=$1`, [ind.id]);
  execSync('npm run db:migrate', { stdio: 'pipe' });
  const got = (await db.query(`SELECT (SELECT qty::float FROM site_receipt_lines WHERE receipt_id=$1) r, (SELECT SUM(qty)::float FROM stock_ledger WHERE ref_type='SITE_GRN' AND ref_id=$1) s,
     (SELECT amount::float FROM vendor_bills WHERE site_receipt_id=$1) a, (SELECT qty_fulfilled::float FROM indent_lines WHERE indent_id=$2) f`, [grn.id, ind.id])).rows[0];
  assert.deepEqual(got, { r: 55, s: 55, a: 55 * 56, f: 55 });
  assert.equal((await call(`/indents/${ind.id}`)).data.status, 'FULFILLED');
  assert.equal((await db.query(`SELECT 1 FROM units WHERE code='ML'`)).rowCount, 0, 'no millilitre unit');
});

test('the dashboard goes by the day the milk is needed', async () => {
  const lk = (await call('/lookups')).data;
  const site = lk.sites[1];
  const milk = lk.items.find((i: any) => i.is_milk);
  const dash = async (from: string, to: string) => (await call(`/dashboard?site_id=${site.id}&item_id=${milk.id}&from=${from}&to=${to}`)).data;
  const n = async (from: string, to: string) => (await dash(from, to)).indent.n;
  const [today0, tomorrow0] = [await n(day(0), day(0)), await n(day(3), day(3))];
  assert.equal((await call('/milk/indents', { body: { site_id: site.id, required_date: day(3), lines: [{ item_id: milk.id, qty: 5 }] } })).status, 201);
  assert.deepEqual([await n(day(0), day(0)), await n(day(3), day(3))], [today0, tomorrow0 + 1]);
});

test('milk goes for approval only to the person the raiser reports to', async () => {
  const lk = (await call('/lookups')).data;
  const site = lk.sites[0];
  const milk = lk.items.find((i: any) => i.is_milk);
  const user = (name: string, role: string, more: object) => call('/users', { body: { name, username: name.toLowerCase(), role, password: 'Temp-pass-1', ...more } });
  // the manager is not assigned to the site, and still sees and approves what is sent to them
  const mgr = await user('Mona', 'SUPERVISOR', { reports_to: boss, site_ids: [] });
  assert.equal(mgr.status, 201, JSON.stringify(mgr.data));
  const mgrEmp = (await call('/users')).data.find((u: any) => u.id === mgr.data.id).employee_id;
  const raiser = await user('Ravi', 'BARISTA', { reports_to: mgrEmp, site_ids: [site.id] });
  assert.equal(raiser.status, 201, JSON.stringify(raiser.data));
  const token = async (name: string) => {
    const first = await signIn(name, 'Temp-pass-1');
    return (await call('/auth/change-password', { token: first, body: { current: 'Temp-pass-1', next: 'Test-pass-2' } })).data.token as string;
  };
  const [mona, ravi] = [await token('mona'), await token('ravi')];
  const ops = await makeUser('OPS_HEAD', { region_id: site.region_id });

  const ind = (await call('/milk/indents', { token: ravi, body: { site_id: site.id, required_date: day(1), lines: [{ item_id: milk.id, qty: 5 }] } })).data;
  const d = (await call(`/indents/${ind.id}`, { token: mona })).data;
  assert.deepEqual([d.status, d.approver_name, d.permissions.canApprove], ['PENDING', 'Mona', true]);
  const listed = (await call('/milk/indents?status=PENDING&mine=true', { token: mona })).data;
  assert.deepEqual(listed.map((x: any) => x.id), [ind.id], 'only what was sent to her');
  assert.ok((await call('/alerts', { token: mona })).data.some((a: any) => /1 milk indent to approve/.test(a.title)));
  assert.equal((await call('/milk/indents?status=PENDING&mine=true', { token: ops })).data.some((x: any) => x.id === ind.id), false);
  assert.equal((await call('/milk/approve', { token: ops, body: { ids: [ind.id] } })).status, 403, 'not the Ops Head');
  assert.equal((await call(`/indents/${ind.id}/approve`, { token: ops, body: {} })).status, 403);
  assert.equal((await call('/milk/approve', { token: mona, body: { ids: [ind.id] } })).status, 200);
  assert.equal((await call(`/indents/${ind.id}`)).data.status, 'APPROVED', 'one approval is enough');

  // Reports to is required, except for the roles at the top
  const ravisId = raiser.data.id;
  assert.match((await call(`/users/${ravisId}`, { method: 'PUT', body: { name: 'Ravi', role: 'BARISTA', reports_to: '' } })).data.error, /report to/);
  assert.equal((await call(`/users/${ravisId}`, { method: 'PUT', body: { name: 'Ravi', role: 'BARISTA', reports_to: boss } })).status, 200);
  assert.equal((await call('/users')).data.find((u: any) => u.id === ravisId).reports_to, boss);
  assert.equal((await user('Omar', 'OPS_HEAD', {})).status, 201, 'an Ops Head reports to nobody');
  assert.match((await user('Sam', 'SUPERVISOR', {})).data.error, /report to/);
});

test('adding a user also adds the linked employee, and that is the only way to add one', async () => {
  const people = async () => (await call('/employees')).data as any[];
  const refused = await call('/employees', { body: { code: 'EMP777', name: 'Direct' } });
  assert.equal(refused.status, 400);
  assert.match(refused.data.error, /Users/);
  const csvAdd = (await call('/master-data/employees/import', { body: { csv: 'Employee Code,Name\nEMP777,Direct', dry_run: false } })).data;
  assert.equal(csvAdd.applied, false);
  assert.match(csvAdd.errors[0].message, /Users/);

  const before = await people();
  const [a, b] = await Promise.all(['Asha', 'Bala'].map((name) => call('/users', { body: { name, role: 'SUPERVISOR', reports_to: boss, employee: { phone: '98100', monthly_salary: '30000' } } })));
  assert.equal(a.status, 201, JSON.stringify(a.data));
  assert.equal(b.status, 201, JSON.stringify(b.data));
  // a site they are deployed to shows on their user, separately from the sites assigned to the login
  const site = (await call('/lookups')).data.sites[0];
  const emp = (await db.query('SELECT employee_id FROM users WHERE id=$1', [a.data.id])).rows[0].employee_id;
  await db.query(`INSERT INTO deployments(employee_id, site_id, from_date) VALUES ($1, $2, CURRENT_DATE)`, [emp, site.id]);
  const listed = (await call('/users')).data.find((u: any) => u.id === a.data.id);
  assert.deepEqual([listed.site_ids, listed.deployed_site_ids], [[], [site.id]]);
  assert.notEqual(a.data.employee_code, b.data.employee_code);
  assert.equal(a.data.login, a.data.employee_code.toLowerCase(), 'no username or email given, so the employee code is the login');
  assert.ok(await signIn(a.data.login, a.data.password));
  const asha = (await people()).find((e) => e.login_user_id === a.data.id);
  assert.deepEqual([asha.name, asha.designation, asha.phone, Number(asha.monthly_salary)], ['Asha', 'Supervisor', '98100', 30000]);

  // a login that fails to save leaves no employee behind
  assert.notEqual((await call('/users', { body: { name: 'Clash', role: 'BARISTA', username: a.data.login } })).status, 201);
  assert.equal((await people()).length, before.length + 2);
  // one login per employee; renaming the login renames the employee
  assert.match((await call('/users', { body: { name: 'X', username: 'second_login', role: 'BARISTA', employee_id: asha.id } })).data.error, /already has a login/);
  assert.equal((await call(`/users/${a.data.id}`, { method: 'PUT', body: { name: 'Asha K', role: 'SUPERVISOR', employee_id: asha.id } })).status, 200);
  assert.equal((await people()).find((e) => e.id === asha.id).name, 'Asha K');
  // vendor logins are not staff
  const vendor = (await call('/vendors')).data[0];
  assert.equal((await call('/users', { body: { name: 'V', username: 'vendor_login', role: 'VENDOR', vendor_id: vendor.id } })).data.employee_code, null);
  assert.equal((await people()).length, before.length + 2);
});

test('milk access is separate from other indents and reports, and a GRN records its time', async () => {
  const lk = (await call('/lookups')).data;
  const milk = lk.items.find((i: any) => i.is_milk), other = lk.items.find((i: any) => !i.is_milk);
  const site = lk.sites[0];
  const role = (await call('/roles', { body: { name: 'Milk Pilot', scope: 'SITES' } })).data.code;
  const put = (access: object) => call(`/roles/${role}/access`, { method: 'PUT', body: { access } });
  await put({ milk_indents: { view: true, edit: true }, milk_reports: { view: true }, dispatch_receive: { edit: true } });
  const pilot = await makeUser(role, { site_ids: [site.id] });
  const as = (path: string, body?: object) => call(path, { token: pilot, body });

  const made = await as('/milk/indents', { site_id: site.id, required_date: day(1), lines: [{ item_id: milk.id, qty: 3 }] });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const general = (await call('/indents', { body: { site_id: site.id, required_date: day(1), lines: [{ item_id: other.id, qty_requested: 1 }] } })).data.id;
  assert.equal((await as(`/indents/${made.data.id}`)).status, 200);
  assert.equal((await as(`/indents/${general}`)).status, 403);
  assert.ok((await as('/indents')).data.every((i: any) => i.kind === 'MILK'));
  assert.equal((await as('/indents', { site_id: site.id, required_date: day(1), lines: [{ item_id: other.id, qty_requested: 1 }] })).status, 403);
  assert.ok((await as('/reports')).data.every((r: any) => r.group === 'milk'));
  assert.equal((await as('/reports/consumption')).status, 403);
  assert.ok((await as('/alerts')).data.every((a: any) => a.link?.startsWith('/milk')));

  // every milk report runs for every grouping, and tomorrow's order is in the report once the dates reach it
  for (const d of (await call('/reports')).data) for (const g of d.dims) assert.equal((await call(`/reports/${d.key}?group_by=${g}`)).status, 200, `${d.key} by ${g}`);
  const ordered = async (to: string) => (await as(`/reports/milk_indents?group_by=d&from=${day(1)}&to=${to}`)).data.rows;
  assert.equal((await ordered(day(1))).length, 1);

  assert.equal((await call('/milk/approve', { body: { ids: [made.data.id] } })).status, 200);
  const line = (await call(`/indents/${made.data.id}`)).data.lines[0].id;
  const vendor = lk.vendors.find((v: any) => v.item_ids.includes(milk.id) && (!v.site_ids.length || v.site_ids.includes(site.id)));
  const receive = (extra: object) => as(`/indents/${made.data.id}/receive`, { vendor_id: vendor.id, lines: [{ indent_line_id: line, qty: 1 }], notes: 'Rest to come', ...extra });
  assert.match((await receive({ notes: '  ' })).data.error, /Less than ordered .* Remarks/, 'short, so remarks are needed');
  assert.equal((await receive({ receipt_time: '25:00' })).status, 400);
  assert.equal((await receive({ receipt_date: day(-1), receipt_time: '05:40' })).status, 201);
  assert.equal((await receive({})).status, 201);
  const [first, second] = (await as(`/indents/${made.data.id}`)).data.site_receipts;
  assert.equal(first.receipt_time, '05:40:00');
  assert.match(second.receipt_time, /^\d\d:\d\d:00$/, 'left out, it is the time now');

  await put({ milk_indents: { view: false }, milk_reports: { view: false }, indents: { view: true }, reports: { view: true } });
  assert.equal((await as('/milk/indents')).status, 403);
  assert.equal((await as(`/indents/${made.data.id}`)).status, 403);
  assert.equal((await as(`/site-receipts/${first.id}`)).status, 403);
  assert.ok((await as('/reports')).data.every((r: any) => r.group !== 'milk'));
});

test('every import template works with its own examples, and an export imports back unchanged', async () => {
  const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = (f: any, rows: any[]) => [f.columns.map((c: any) => cell(c.label)), ...rows.map((x) => f.columns.map((c: any) => cell(x[c.key])))].map((x) => x.join(',')).join('\n');
  const load = async (key: string, text: string) => (await call(`/master-data/${key}/import`, { body: { csv: text, dry_run: false } })).data;
  const masters = (await call('/master-data')).data as { key: string }[];
  // the employee file only updates people who were added as users
  for (const code of ['EMP9000', 'EMP9001']) assert.equal((await call('/users', { body: { name: code, role: 'BARISTA', reports_to: boss, employee: { code } } })).status, 201);
  for (const { key } of masters) {
    const t = (await call(`/master-data/${key}/template`)).data;
    assert.match((await call(`/master-data/${key}/import`, { body: { csv: csv(t, t.rows) } })).data.error, /no data rows/, key); // an untouched template adds nothing
    const first = t.columns[0].key;
    const done = await load(key, csv(t, t.rows.slice(1).map((x: any) => ({ ...x, [first]: x[first].slice(1) }))));
    assert.equal(done.applied, true, `${key}: ${JSON.stringify(done)}`);
    assert.deepEqual(done.warnings, []);
  }
  for (const { key } of masters) {
    const x = (await call(`/master-data/${key}/export`)).data;
    const back = await load(key, csv(x, x.rows));
    assert.equal(back.unchanged, x.rows.length, `${key}: ${JSON.stringify(back)}`);
  }
  const find = async (path: string, code: string) => (await call(path)).data.find((x: any) => x.code === code);
  const milk = await find('/items', 'MILK-FC');
  assert.equal(milk.is_milk, true);
  assert.deepEqual((await find('/vendors', 'V901')).item_ids, [milk.id]);
  assert.equal((await find('/employees', 'EMP9001')).reports_to_name, 'Sunita Verma');
  assert.equal((await find('/vendors', 'V901')).site_ids.length, 1);
  const vendor = async (list: string) => load('vendors', `Code,Products Supplied\nV901,"${list}"`);
  assert.equal((await vendor('COCOA; milk-fc')).updated, 1);
  assert.equal((await find('/vendors', 'V901')).item_ids.length, 2);
  assert.match((await vendor('MILK-FC; NOPE')).errors[0].message, /NOPE/);
  assert.equal((await vendor('')).unchanged, 1);
  assert.equal((await vendor('ANY')).updated, 1);
  assert.equal((await find('/vendors', 'V901')).item_ids.length, 0);
});

test('a server fault is recorded once, with its reference, and private fields hidden', async () => {
  await db.query('ALTER TABLE goods_types RENAME TO goods_types_gone');
  let a, b;
  try {
    a = await call('/goods-types', { body: { code: 'X', name: 'X', password: 'hunter22' } });
    b = await call('/goods-types', { body: { code: 'X', name: 'X', password: 'hunter22' } });
  } finally {
    await db.query('ALTER TABLE goods_types_gone RENAME TO goods_types');
  }
  assert.equal(a.status, 500);
  assert.ok(a.data.error.includes(a.data.ref));
  assert.ok(!/goods_types/.test(a.data.error), 'no internals shown to people');
  const found = (await call(`/problems?q=${a.data.ref}`)).data;
  assert.equal(found.length, 1);
  assert.equal(found[0].times, 2);
  const full = (await call(`/problems/${found[0].id}`)).data;
  assert.deepEqual(full.refs, [a.data.ref, b!.data.ref]);
  assert.equal(full.details.body.password, '(hidden)');
  assert.match(full.stack, /goods_types/);
  assert.equal((await call(`/problems/${full.id}`, { method: 'PUT', body: { resolved: true, note: 'fixed' } })).status, 200);
  assert.ok(!(await call('/problems')).data.some((p: any) => p.id === full.id), 'leaves the open list');
});

test('people can report problems, and only those with access can read them', async () => {
  const t = await signIn('barista_t', 'Test-pass-2');
  const sent = await call('/problems', { token: t, body: { message: 'The total looks wrong', path: '/milk/new', steps: ['page: /milk'], device: { screen: '390x844' } } });
  assert.equal(sent.status, 201);
  assert.equal((await call('/problems', { token: t })).status, 403);
  assert.equal((await call('/problems', { token: t, body: { message: 'x' } })).status, 400);
  const [p] = (await call(`/problems?q=${sent.data.ref}`)).data;
  assert.equal(p.user_name, 'barista_t');
  assert.ok((await call('/alerts')).data.some((a: any) => a.type === 'PROBLEMS'));
});

test('app errors are accepted signed out, and limited', async () => {
  const send = (n: number) => call('/client-errors', { token: '', body: { kind: 'error', message: `boom ${'x'.repeat(n)}`, stack: 'at x' } });
  for (let i = 1; i <= 45; i++) assert.equal((await send(i)).status, 202);
  assert.equal((await db.query(`SELECT COUNT(*)::int n FROM problem_log WHERE source='APP'`)).rows[0].n, 40);
});

test('repeated wrong passwords are blocked', async () => {
  const codes = [];
  for (let i = 0; i < 9; i++) codes.push((await call('/auth/login', { token: '', body: { login: 'nobody', password: 'x' } })).status);
  assert.deepEqual(codes, [...Array(8).fill(401), 429]);
  assert.ok(await signIn('admin', PASSWORD), 'others at the same address can still sign in');
});

test('a lost database connection does not stop the server', async () => {
  await db.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await call('/lookups')).status, 200);
});
