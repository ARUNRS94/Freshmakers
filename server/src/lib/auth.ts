import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { actor, one, q, Where } from './db.js';
import { forbidden, HttpError } from './http.js';
import { log, PRODUCTION } from './log.js';
import { MODULES, VIEW_GATES, type Level, type ModuleKey } from './access.js';

/** A role code from the roles table. Built-in codes also drive workflow, such as approval stages. */
export type Role = string;

export type Access = Record<string, { view: boolean; edit: boolean }>;

export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: Role;
  role_name: string;
  username: string | null;
  /** a temporary password must be replaced before anything else */
  must_change_password: boolean;
  session_version: number;
  region_id: number | null;
  vendor_id: number | null;
  employee_id: number | null;
  /** null = all sites */
  siteIds: number[] | null;
  access: Access;
}

declare global {
  namespace Express {
    interface Request {
      user: AuthUser;
    }
  }
}

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
// anyone could sign in as anyone with a secret that is published in the code, so production will not start on one
if (PRODUCTION && ['dev-secret-change-me', 'change-me-to-a-long-random-string'].includes(SECRET))
  throw new Error('JWT_SECRET is not set. Add a long random value to the server environment variables.');
if (PRODUCTION && SECRET.length < 32) log('warn', 'weak_jwt_secret', { hint: 'Use a JWT_SECRET of at least 32 random characters' });
/** The token carries the session version it was issued under, so a password change can end it */
export const signToken = (userId: number, version: number) => jwt.sign({ uid: userId, v: version }, SECRET, { expiresIn: '12h' });

/** Every site a site-scoped login reaches, and how: ASSIGNED to the login, DEPLOYED (where their linked employee is deployed today)
 *  or HIERARCHY (below their positions in the hierarchy map). An inactive position stops only its own people seeing anything;
 *  its sites still roll up to the positions above it. */
export async function siteSources(userId: number, employeeId: number | null) {
  return q<{ site_id: number; source: 'ASSIGNED' | 'DEPLOYED' | 'HIERARCHY' }>(
    `SELECT site_id, 'ASSIGNED' source FROM user_sites WHERE user_id=$1
     UNION SELECT d.site_id, 'DEPLOYED' FROM deployments d WHERE d.employee_id=$2 AND d.from_date<=CURRENT_DATE AND (d.to_date IS NULL OR d.to_date>=CURRENT_DATE)
     UNION SELECT hs.site_id, 'HIERARCHY' FROM hierarchy_node_sites hs WHERE hs.node_id IN (
       WITH RECURSIVE below AS (
         SELECT n.id FROM hierarchy_nodes n WHERE n.active AND (n.id IN (SELECT node_id FROM hierarchy_node_users WHERE user_id=$1)
           OR n.id IN (SELECT he.node_id FROM hierarchy_node_employees he JOIN users u ON u.employee_id=he.employee_id WHERE u.id=$1))
         UNION SELECT c.id FROM hierarchy_nodes c JOIN below b ON c.parent_id=b.id)
       SELECT id FROM below)`,
    [userId, employeeId]);
}

export async function loadUser(id: number): Promise<AuthUser | undefined> {
  const u = await one<any>(
    // a linked login goes by the employee's name, so people see who they are, not "Barista – Demo"
    `SELECT u.id, COALESCE(e.name, u.name) name, u.email, u.username, u.role, u.region_id, u.vendor_id, u.employee_id, u.active,
            u.must_change_password, u.session_version, e.active employee_active, r.name role_name, r.scope
     FROM users u JOIN roles r ON r.code=u.role LEFT JOIN employees e ON e.id=u.employee_id WHERE u.id=$1`,
    [id],
  );
  // leaving the company (employee made inactive) ends their access too
  if (!u || !u.active || u.employee_active === false) return undefined;
  let siteIds: number[] | null = null;
  if (u.scope === 'SITES') {
    // assigned sites, wherever their linked employee is deployed today, and every site below their positions in the hierarchy map.
    // An inactive position stops only its own people seeing anything; its sites still roll up to the positions above it.
    siteIds = [...new Set((await siteSources(id, u.employee_id)).map((r) => r.site_id))];
  } else if (u.scope === 'REGION' && u.region_id) {
    // their region, plus anything below their positions in the hierarchy map
    siteIds = (await q<{ id: number }>(`SELECT id FROM sites WHERE region_id=$2
       UNION SELECT hs.site_id AS id FROM hierarchy_node_sites hs WHERE hs.node_id IN (
         WITH RECURSIVE below AS (
           SELECT n.id FROM hierarchy_nodes n WHERE n.active AND (n.id IN (SELECT node_id FROM hierarchy_node_users WHERE user_id=$1)
             OR n.id IN (SELECT he.node_id FROM hierarchy_node_employees he JOIN users u ON u.employee_id=he.employee_id WHERE u.id=$1))
           UNION SELECT c.id FROM hierarchy_nodes c JOIN below b ON c.parent_id=b.id)
         SELECT id FROM below)`, [id, u.region_id])).map((r) => r.id);
  } else if (u.scope === 'VENDOR') {
    siteIds = [];
  }
  const access: Access = {};
  if (u.role === 'ADMIN') {
    for (const m of MODULES) access[m.key] = { view: true, edit: true };
  } else {
    for (const r of await q<any>('SELECT module,can_view,can_edit FROM role_access WHERE role=$1', [u.role]))
      access[r.module] = { view: r.can_view || r.can_edit, edit: r.can_edit };
  }
  delete u.active;
  delete u.scope;
  delete u.employee_active;
  return { ...u, siteIds, access };
}

/** Who a request is from, for logging only: it does not check that the account is still active */
export function tokenUserId(req: Request): number | null {
  try {
    return (jwt.verify(String(req.headers.authorization).slice(7), SECRET) as { uid: number }).uid;
  } catch {
    return null;
  }
}

/** All someone with a temporary password can do */
const PASSWORD_PATHS = ['/auth/me', '/auth/change-password'];

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) return next(new HttpError(401, 'Not signed in'));
  let payload: { uid: number; v?: number };
  try {
    payload = jwt.verify(h.slice(7), SECRET) as { uid: number; v?: number };
  } catch {
    return next(new HttpError(401, 'Session expired, please sign in again'));
  }
  const user = await loadUser(payload.uid);
  if (!user) return next(new HttpError(401, 'Account disabled or missing'));
  if ((payload.v ?? 0) !== user.session_version)
    return next(new HttpError(401, 'Your password was changed. Please sign in again.'));
  if (user.must_change_password && !PASSWORD_PATHS.includes(req.path))
    return next(new HttpError(403, 'Choose a new password to continue'));
  req.user = user;
  actor.run({ userId: user.id }, next);
}

export const hasAccess = (user: AuthUser, module: ModuleKey, level: Level = 'view') =>
  user.role === 'ADMIN' || !!user.access[module]?.[level];

/** Milk indents have their own access, separate from every other indent */
export const canSeeIndent = (user: AuthUser, kind: string) => hasAccess(user, kind === 'MILK' ? 'milk_indents' : 'indents');
/** The kinds of indent someone sees in lists, alerts and the dashboard, for `i.kind = ANY(…)`. */
export const indentKinds = (user: AuthUser) => ['GENERAL', 'MILK'].filter((k) => canSeeIndent(user, k));

export const need =
  (module: ModuleKey, level: Level = 'edit') =>
  (req: Request, _res: Response, next: NextFunction) =>
    next(hasAccess(req.user, module, level) ? undefined : forbidden());

/** Applies the role access table to every read endpoint */
export function viewGate(req: Request, _res: Response, next: NextFunction) {
  if (req.method !== 'GET') return next();
  const gate = VIEW_GATES.find((g) => req.path === g.path || req.path.startsWith(g.path + '/'));
  if (!gate || hasAccess(req.user, gate.module, gate.level) || gate.orView?.some((m) => hasAccess(req.user, m)) || gate.orEdit?.some((m) => hasAccess(req.user, m, 'edit'))) return next();
  next(forbidden());
}

export function canAccessSite(user: AuthUser, siteId: number) {
  return user.siteIds === null || user.siteIds.includes(Number(siteId));
}
export function assertSite(user: AuthUser, siteId: number) {
  if (!canAccessSite(user, siteId)) throw forbidden('You are not assigned to this site');
}

/**
 * Applies the standard dashboard/report slicers (region, client, site) and
 * the user's data scope to a query joined to `sites` as alias `s`.
 */
export function siteFilters(req: Request, w: Where, alias = 's') {
  const { region_id, client_id, site_id } = req.query as Record<string, string | undefined>;
  if (region_id) w.add(`${alias}.region_id = ?`, Number(region_id));
  if (client_id) w.add(`${alias}.client_id = ?`, Number(client_id));
  if (site_id) w.add(`${alias}.id = ?`, Number(site_id));
  if (req.user.siteIds !== null) w.add(`${alias}.id = ANY(?)`, req.user.siteIds);
  return w;
}
