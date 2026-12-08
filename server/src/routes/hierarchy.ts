import { Router } from 'express';
import type { PoolClient } from 'pg';
import { q, one, tx } from '../lib/db.js';
import { need } from '../lib/auth.js';
import { bad, notFound, num, str } from '../lib/http.js';

const r = Router();

/** The whole map: positions with their own sites and users, plus the sites and users that can be assigned */
r.get('/hierarchy', async (_req, res) => {
  const [nodes, nodeSites, nodeUsers, nodeEmployees, sites, users, employees] = await Promise.all([
    q('SELECT id, name, level, parent_id, active FROM hierarchy_nodes ORDER BY name'),
    q<{ node_id: number; site_id: number }>('SELECT node_id, site_id FROM hierarchy_node_sites'),
    q<{ node_id: number; user_id: number }>('SELECT node_id, user_id FROM hierarchy_node_users'),
    q<{ node_id: number; employee_id: number }>('SELECT node_id, employee_id FROM hierarchy_node_employees'),
    q(`SELECT s.id, s.code, s.name, s.city, s.active, c.name client_name FROM sites s JOIN clients c ON c.id=s.client_id ORDER BY s.code`),
    q(`SELECT u.id, COALESCE(e.name, u.name) name, u.username, u.email, u.active, ro.name role_name
       FROM users u JOIN roles ro ON ro.code=u.role LEFT JOIN employees e ON e.id=u.employee_id ORDER BY 2`),
    q('SELECT id, code, name, designation, active FROM employees ORDER BY name'),
  ]);
  const setting = await one<{ value: Record<string, string | null> }>("SELECT value FROM app_settings WHERE key='designation_hierarchy'");
  res.json({
    nodes: nodes.map((n: any) => ({
      ...n,
      site_ids: nodeSites.filter((x) => x.node_id === n.id).map((x) => x.site_id),
      user_ids: nodeUsers.filter((x) => x.node_id === n.id).map((x) => x.user_id),
      employee_ids: nodeEmployees.filter((x) => x.node_id === n.id).map((x) => x.employee_id),
    })),
    sites,
    users,
    employees,
    // designations in use, so a custom one typed on an employee still appears as a level
    levels: [...new Set([...nodes.map((n: any) => n.level), ...employees.map((e: any) => e.designation)])],
    // who each designation reports to; null until someone saves it (the screen then uses its defaults)
    designation_parents: setting?.value ?? null,
  });
});

/** Saves who each designation reports to, refusing loops such as A under B under A */
r.put('/hierarchy/designations', need('hierarchy'), async (req, res) => {
  const raw = req.body?.parents;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('parents is required');
  const parents: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(raw)) {
    const name = String(k).trim();
    if (!name || name.length > 60) throw bad('Invalid designation');
    const parent = v == null || v === '' ? null : String(v).trim();
    if (parent === name) throw bad(`${name} cannot report to itself`);
    parents[name] = parent;
  }
  for (const start of Object.keys(parents)) {
    const seen = new Set([start]);
    for (let p = parents[start]; p; p = parents[p] ?? null) {
      if (seen.has(p)) throw bad(`Reporting loop: ${[...seen].join(' > ')} > ${p}`);
      seen.add(p);
    }
  }
  await q("INSERT INTO app_settings(key,value) VALUES ('designation_hierarchy',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(parents)]);
  res.json({ ok: true });
});

/** Refuses a parent that is the node itself or sits below it, which would make a loop */
async function checkParent(c: PoolClient, nodeId: number | null, parentId: number | null) {
  if (parentId === null) return;
  const parent = await one('SELECT id FROM hierarchy_nodes WHERE id=$1', [parentId], c);
  if (!parent) throw bad('Parent position not found');
  if (nodeId === null) return;
  const loop = await one(
    `WITH RECURSIVE below AS (SELECT id FROM hierarchy_nodes WHERE id=$1
       UNION SELECT h.id FROM hierarchy_nodes h JOIN below b ON h.parent_id=b.id)
     SELECT 1 FROM below WHERE id=$2`, [nodeId, parentId], c);
  if (loop) throw bad('A position cannot sit under itself or one of the positions below it');
}

async function saveMembers(c: PoolClient, nodeId: number, body: any) {
  if (Array.isArray(body.site_ids)) {
    const siteIds = body.site_ids.map(Number).filter(Boolean);
    // a site belongs to one position: assigning it here moves it from wherever it was
    await c.query('DELETE FROM hierarchy_node_sites WHERE site_id = ANY($1) AND node_id <> $2', [siteIds, nodeId]);
    await c.query('DELETE FROM hierarchy_node_sites WHERE node_id=$1 AND NOT (site_id = ANY($2))', [nodeId, siteIds]);
    for (const s of siteIds) await c.query('INSERT INTO hierarchy_node_sites(node_id, site_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [nodeId, s]);
  }
  if (Array.isArray(body.employee_ids)) {
    const employeeIds = body.employee_ids.map(Number).filter(Boolean);
    await c.query('DELETE FROM hierarchy_node_employees WHERE node_id=$1 AND NOT (employee_id = ANY($2))', [nodeId, employeeIds]);
    for (const e of employeeIds) await c.query('INSERT INTO hierarchy_node_employees(node_id, employee_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [nodeId, e]);
  }
  if (Array.isArray(body.user_ids)) {
    const userIds = body.user_ids.map(Number).filter(Boolean);
    await c.query('DELETE FROM hierarchy_node_users WHERE node_id=$1 AND NOT (user_id = ANY($2))', [nodeId, userIds]);
    for (const u of userIds) await c.query('INSERT INTO hierarchy_node_users(node_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [nodeId, u]);
  }
}

r.post('/hierarchy/nodes', need('hierarchy'), async (req, res) => {
  const name = str(req.body.name);
  if (!name) throw bad('Name is required');
  const level = str(req.body.level) ?? 'Supervisor';
  const parentId = num(req.body.parent_id) ?? null;
  const id = await tx(async (c) => {
    await checkParent(c, null, parentId);
    const row = await one<{ id: number }>('INSERT INTO hierarchy_nodes(name, level, parent_id) VALUES ($1,$2,$3) RETURNING id', [name, level, parentId], c);
    await saveMembers(c, row!.id, req.body);
    return row!.id;
  });
  res.status(201).json({ id });
});

r.put('/hierarchy/nodes/:id', need('hierarchy'), async (req, res) => {
  const id = Number(req.params.id);
  await tx(async (c) => {
    const node = await one<any>('SELECT * FROM hierarchy_nodes WHERE id=$1 FOR UPDATE', [id], c);
    if (!node) throw notFound('Position');
    const parentId = req.body.parent_id === undefined ? node.parent_id : num(req.body.parent_id) ?? null;
    await checkParent(c, id, parentId);
    await c.query('UPDATE hierarchy_nodes SET name=$2, level=$3, parent_id=$4, active=$5 WHERE id=$1',
      [id, str(req.body.name) ?? node.name, str(req.body.level) ?? node.level, parentId, req.body.active ?? node.active]);
    await saveMembers(c, id, req.body);
  });
  res.json({ ok: true });
});

r.delete('/hierarchy/nodes/:id', need('hierarchy'), async (req, res) => {
  const id = Number(req.params.id);
  const child = await one('SELECT 1 FROM hierarchy_nodes WHERE parent_id=$1', [id]);
  if (child) throw bad('Move or delete the positions under it first');
  const row = await one('DELETE FROM hierarchy_nodes WHERE id=$1 RETURNING id', [id]);
  if (!row) throw notFound('Position');
  res.json({ ok: true });
});

export default r;
