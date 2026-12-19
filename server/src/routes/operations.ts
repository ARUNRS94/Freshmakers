import { Router } from 'express';
import { APPROVED_BY } from '../lib/stock.js';
import type { PoolClient } from 'pg';
import { q, one, pool, tx, Where, nextDocNo, setting, type Db } from '../lib/db.js';
import { need, assertSite, canAccessSite, canSeeIndent, indentKinds, hasAccess, siteFilters, type Role, type AuthUser } from '../lib/auth.js';
import { bad, forbidden, notFound, date, num, must, today, addDays, arrivalTime, lines } from '../lib/http.js';
import { WAITING, postLedger, stockQty, avgCost, ensureStock, vendorRate, clientRate, refreshIndent, audit, customerTermsDays, assertVendorServes, assertVendorSupplies, assertWholeLitres } from '../lib/stock.js';
import { rewriteSiteReceipt } from '../lib/receipts.js';
import { photoIds, savePhotos, sendPhoto } from '../lib/photos.js';

const r = Router();
const PAY_MODES = ['CASH', 'UPI', 'CARD', 'CREDIT'];

/* ================================================================ INDENTS */
const RANK: Record<string, number> = { BARISTA: 1, MANAGER: 2, SUPERVISOR: 3, OPS_HEAD: 4, CBO: 5, SCM: 6, ADMIN: 7 };

async function chain(): Promise<Role[]> {
  return setting<Role[]>('indent_approval_chain', ['MANAGER', 'SUPERVISOR', 'OPS_HEAD', 'CBO']);
}
/** Milk needs the Ops Head only; other direct-from-vendor indents also need the SCM Manager before the site receives */
async function chainFor(ind: { route: string; kind?: string; bought_locally?: boolean }): Promise<Role[]> {
  if (ind.bought_locally) return []; // bought by the site itself, with no approval
  if (ind.kind === 'MILK') return ['OPS_HEAD'];
  const ch = await chain();
  return ind.route === 'DIRECT' && !ch.includes('SCM') ? [...ch, 'SCM'] : ch;
}

/** Supply route per item, from its category: WAREHOUSE (via a DC) or DIRECT (vendor to site). Milk products are MILK. */
async function itemRoutes(c: PoolClient, itemIds: number[]) {
  const rows = await q<{ id: number; route: string }>(
    `SELECT i.id, CASE WHEN i.is_milk THEN 'MILK' ELSE COALESCE(ic.route, 'WAREHOUSE') END route FROM items i LEFT JOIN item_categories ic ON ic.id=i.category_id WHERE i.id = ANY($1)`,
    [itemIds], c);
  return new Map(rows.map((r) => [r.id, r.route]));
}

/** next approval stage strictly above the given rank */
function nextStage(ch: Role[], aboveRank: number): Role | null {
  return ch.find((s) => (RANK[s] ?? 0) > aboveRank) ?? null;
}

/** Whether indent `i` was bought by the site from a nearby shop, so it needed no approval */
const BOUGHT_LOCALLY = `EXISTS (SELECT 1 FROM vendors lv WHERE lv.id=i.vendor_id AND lv.vendor_type='LOCAL_MARKET')`;

export async function loadIndent(id: number, user: AuthUser, c?: PoolClient) {
  const ind = await one<any>(`SELECT i.*, ${BOUGHT_LOCALLY} bought_locally FROM indents i WHERE i.id=$1` + (c ? ' FOR UPDATE' : ''), [id], c);
  if (!ind) throw notFound('Indent');
  // whoever an indent was sent to for approval can open it, even for a site they are not assigned to
  if (!canAccessSite(user, ind.site_id) && ind.approver_id !== user.id) throw forbidden('You are not assigned to this site');
  if (!canSeeIndent(user, ind.kind)) throw forbidden();
  return ind;
}

/** Who can approve, reject or send back an indent waiting for approval: the person it was sent to, else its stage's role; an admin always */
export const canDecide = (ind: { approver_id?: number | null; current_stage?: string | null }, u: AuthUser) =>
  u.role === 'ADMIN' || (ind.approver_id ? ind.approver_id === u.id : u.role === ind.current_stage);

/** The active login of the person the user reports to (Reports to on their employee record), if any */
export async function managerOf(c: Db, userId: number) {
  return one<{ id: number; name: string; role: string }>(
    `SELECT mu.id, me.name, mu.role FROM users u JOIN employees e ON e.id=u.employee_id JOIN employees me ON me.id=e.reports_to
     JOIN users mu ON mu.employee_id=me.id AND mu.active WHERE u.id=$1 AND mu.id<>u.id ORDER BY mu.id LIMIT 1`, [userId], c);
}

/** Name of whoever indent `i` waits for, when it was sent to a person */
export const APPROVER_NAME = (i = 'i') => `(SELECT COALESCE(ae.name, au.name) FROM users au LEFT JOIN employees ae ON ae.id=au.employee_id WHERE au.id=${i}.approver_id)`;

r.get('/indents', async (req, res) => {
  const w = siteFilters(req, new Where());
  w.add('i.kind = ANY(?)', indentKinds(req.user));
  const st = req.query.status as string | undefined;
  if (st === 'OPEN') w.add(`i.status IN ('DRAFT','PENDING','APPROVED','PARTIAL')`);
  else if (st === 'CLOSED') w.add(`i.status IN ('FULFILLED','CLOSED','REJECTED','CANCELLED')`);
  else if (st === 'TO_FULFIL') w.add(`i.status IN ('APPROVED','PARTIAL')`);
  else if (st) w.add('i.status = ?', st);
  if (req.query.kind) w.add('i.kind = ?', String(req.query.kind));
  if (req.query.route) w.add('i.route = ?', String(req.query.route));
  if (req.query.from) w.add('i.indent_date >= ?', date(req.query.from));
  if (req.query.to) w.add('i.indent_date <= ?', date(req.query.to));
  if (req.query.required_date) w.add('i.required_date = ?', date(req.query.required_date));
  if (req.query.awaiting_me === 'true') {
    if (req.user.role === 'WAREHOUSE_EXEC') w.add(`i.status IN ('APPROVED','PARTIAL') AND i.route='WAREHOUSE'`);
    else if (req.user.role !== 'ADMIN') w.add(`i.status='PENDING' AND i.current_stage = ?`, req.user.role);
    else w.add(`i.status IN ('PENDING','APPROVED','PARTIAL')`);
  }
  res.json(await q(
    `SELECT i.*, s.name site_name, c.name client_name, rg.name region_name, u.name created_by_name, ap.name approved_by_name, ap.on_day approved_on,
            COUNT(l.id)::int line_count,
            SUM(COALESCE(l.qty_approved,l.qty_requested)) total_qty,
            SUM(LEAST(l.qty_fulfilled, COALESCE(l.qty_approved,l.qty_requested))) fulfilled_qty,
            (i.required_date < CURRENT_DATE AND ${WAITING}) overdue
     FROM indents i JOIN sites s ON s.id=i.site_id JOIN clients c ON c.id=s.client_id JOIN regions rg ON rg.id=s.region_id
     LEFT JOIN users u ON u.id=i.created_by LEFT JOIN indent_lines l ON l.indent_id=i.id
     ${APPROVED_BY}
     ${w.sql} GROUP BY i.id, s.name, c.name, rg.name, u.name, ap.name, ap.on_day
     ORDER BY CASE i.priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 ELSE 2 END, i.required_date, i.id DESC LIMIT 1000`, w.params));
});

r.get('/indents/:id', async (req, res) => {
  const ind = await loadIndent(Number(req.params.id), req.user);
  const [head] = await q(
    `SELECT i.*, s.code site_code, s.name site_name, s.client_id, c.name client_name, u.name created_by_name,
            v.name vendor_name, v.phone vendor_phone, v.address vendor_address, ${SITE_VENDORS} site_vendors, ${SUPERVISOR()} supervisor_name, ${APPROVER_NAME()} approver_name FROM indents i
     JOIN sites s ON s.id=i.site_id JOIN clients c ON c.id=s.client_id LEFT JOIN vendors v ON v.id=i.vendor_id LEFT JOIN users u ON u.id=i.created_by WHERE i.id=$1`, [ind.id]);
  const [ls, approvals, dispatches, lps, pos] = await Promise.all([
    q(`SELECT l.*, it.code item_code, it.name item_name, it.uom, it.category, it.min_order_qty, it.is_milk,
              (SELECT json_object_agg(a.vendor_id, a.since) FROM (SELECT vr.vendor_id, MIN(vr.effective_from)::text since FROM vendor_item_rates vr
                 WHERE vr.item_id=l.item_id GROUP BY 1) a) agreed_since,
              COALESCE((SELECT SUM(qty) FROM stock_ledger x WHERE x.site_id=$2 AND x.item_id=l.item_id),0) site_stock,
              COALESCE((SELECT SUM(qty) FROM stock_ledger x WHERE x.warehouse_id IS NOT NULL AND x.item_id=l.item_id),0) wh_stock
       FROM indent_lines l JOIN items it ON it.id=l.item_id WHERE l.indent_id=$1 ORDER BY it.category, it.name`, [ind.id, ind.site_id]),
    q(`SELECT a.*, u.name user_name FROM indent_approvals a LEFT JOIN users u ON u.id=a.user_id WHERE indent_id=$1 ORDER BY acted_at`, [ind.id]),
    q(`SELECT id, dispatch_no, dispatch_date, status FROM dispatches WHERE indent_id=$1 ORDER BY id`, [ind.id]),
    q(`SELECT lp.id, lp.lp_no, lp.purchase_date, lp.purchase_time, v.name vendor_name, ARRAY(SELECT p.id FROM grn_photos p WHERE p.lp_id=lp.id ORDER BY p.id) photos
       FROM local_purchases lp JOIN vendors v ON v.id=lp.vendor_id WHERE lp.indent_id=$1 ORDER BY lp.id`, [ind.id]),
    q(`SELECT id, po_no, po_date, status FROM purchase_orders WHERE indent_id=$1 ORDER BY id`, [ind.id]),
  ]);
  const ch = await chainFor(ind);
  const receipts = await q(`SELECT r.id, r.receipt_no, r.receipt_date, r.receipt_time, r.notes, v.name vendor_name, ARRAY(SELECT p.id FROM grn_photos p WHERE p.site_receipt_id=r.id ORDER BY p.id) photos FROM site_receipts r JOIN vendors v ON v.id=r.vendor_id
                             WHERE r.indent_id=$1 ORDER BY r.id`, [ind.id]);
  const open = ['APPROVED', 'PARTIAL'].includes(ind.status);
  const canApprove = ind.status === 'PENDING' && canDecide(ind, req.user);
  // warehouse items go out on a delivery challan; direct items (milk) are received at the site
  const canFulfil = open && ind.route === 'WAREHOUSE' && hasAccess(req.user, 'dispatches', 'edit');
  const canReceive = open && ind.route === 'DIRECT' && hasAccess(req.user, 'dispatch_receive', 'edit');
  // the vendor may have been mapped to the site after the indent was raised
  const likelyVendor = ind.vendor_id ?? (canReceive ? await onlyVendorFor(pool, ls.map((l: any) => l.item_id), ind.site_id) : null);
  res.json({ ...head, bought_locally: ind.bought_locally, likely_vendor_id: likelyVendor, lines: ls, approvals, dispatches, local_purchases: lps, purchase_orders: pos, site_receipts: receipts, chain: ch,
    permissions: { canApprove, canFulfil, canReceive } });
});

async function validateIndentLines(c: PoolClient, ls: any[]) {
  const seen = new Set<number>();
  for (const l of ls) {
    if (!l.item_id || !(Number(l.qty_requested) > 0)) throw bad('Each line needs an item and a quantity greater than 0');
    if (seen.has(Number(l.item_id))) throw bad('An item appears twice in the indent');
    seen.add(Number(l.item_id));
  }
  await assertWholeLitres(c, ls.map((l) => ({ item_id: l.item_id, qty: l.qty_requested })));
}

export async function submitIndent(c: PoolClient, ind: any, user: AuthUser) {
  const ch = await chainFor(ind);
  let stage: string | null;
  let approver: number | null = null;
  if (ind.kind === 'MILK') {
    // milk goes to the person the raiser reports to; with nobody there who can sign in, to any Ops Head. An Ops Head or admin needs nobody.
    const boss = ['OPS_HEAD', 'ADMIN'].includes(user.role) ? null : await managerOf(c, user.id);
    stage = ['OPS_HEAD', 'ADMIN'].includes(user.role) ? null : boss?.role ?? 'OPS_HEAD';
    approver = boss?.id ?? null;
  } else stage = nextStage(ch, RANK[user.role] ?? 0);
  await c.query(`UPDATE indents SET status=$2, current_stage=$3, approver_id=$4 WHERE id=$1`, [ind.id, stage ? 'PENDING' : 'APPROVED', stage, approver]);
  await c.query(`INSERT INTO indent_approvals(indent_id,stage,action,user_id) VALUES ($1,$2,'SUBMIT',$3)`, [ind.id, user.role, user.id]);
}

/** The vendor for a direct-supply indent, when only one can be meant: they are mapped to every product and deliver to the site.
 *  Vendors mapped to the site itself come before vendors who are not limited to any sites. Null leaves it to be chosen. */
export async function onlyVendorFor(c: Db, itemIds: number[], siteId: number): Promise<number | null> {
  const rows = await q<{ id: number; mapped: boolean }>(
    `SELECT v.id, EXISTS (SELECT 1 FROM vendor_sites vs WHERE vs.vendor_id=v.id AND vs.site_id=$3) mapped
     FROM vendors v JOIN vendor_items vi ON vi.vendor_id=v.id WHERE v.active AND vi.item_id = ANY($1)
       AND (NOT EXISTS (SELECT 1 FROM vendor_sites vs WHERE vs.vendor_id=v.id) OR EXISTS (SELECT 1 FROM vendor_sites vs WHERE vs.vendor_id=v.id AND vs.site_id=$3))
     GROUP BY v.id HAVING COUNT(*) = $2`,
    [itemIds, itemIds.length, siteId], c);
  const mapped = rows.filter((v) => v.mapped);
  const best = mapped.length ? mapped : rows;
  return best.length === 1 ? best[0].id : null;
}

/** For indent `i` with no vendor yet: the active vendors mapped to its site who supply something on it, as JSON */
export const SITE_VENDORS = `(SELECT json_agg(json_build_object('id', mv.id, 'name', mv.name, 'phone', mv.phone, 'address', mv.address) ORDER BY mv.name)
  FROM vendors mv JOIN vendor_sites ms ON ms.vendor_id=mv.id AND ms.site_id=i.site_id
  WHERE mv.active AND (NOT EXISTS (SELECT 1 FROM vendor_items mi WHERE mi.vendor_id=mv.id)
    OR EXISTS (SELECT 1 FROM vendor_items mi JOIN indent_lines ml ON ml.item_id=mi.item_id WHERE mi.vendor_id=mv.id AND ml.indent_id=i.id)))`;

/** Free-text remarks on a GRN: trimmed, at most 1000 characters, none when blank */
const remarks = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 1000) : null);

/** After a site GRN: when less than ordered has now been received of anything this vendor supplies, the GRN must say why */
async function assertShortExplained(c: PoolClient, indentId: number, vendorId: number, notes: string | null) {
  if (notes) return;
  const short = await q<{ name: string }>(
    `SELECT it.name FROM indent_lines il JOIN items it ON it.id=il.item_id
     WHERE il.indent_id=$1 AND il.qty_fulfilled < COALESCE(il.qty_approved, il.qty_requested) - 1e-9
       AND (NOT EXISTS (SELECT 1 FROM vendor_items vi WHERE vi.vendor_id=$2) OR EXISTS (SELECT 1 FROM vendor_items vi WHERE vi.vendor_id=$2 AND vi.item_id=il.item_id))
     ORDER BY it.name`, [indentId, vendorId], c);
  if (short.length) throw bad(`Less than ordered was received of ${short.map((x) => x.name).join(', ')}. Say why in Remarks / notes.`);
}

/** Days ahead milk can be ordered for: today and the next 7, so a holiday can be skipped */
export const MILK_DAYS_AHEAD = 7;

/** Milk does not keep, so it is only ordered from today to a week ahead */
export function checkMilkDay(day: string) {
  if (day < today() || day > addDays(today(), MILK_DAYS_AHEAD)) throw bad(`Milk can only be ordered for today or the next ${MILK_DAYS_AHEAD} days`);
}

/** The supervisor of indent `i`'s site: whoever is deployed there on the day the milk is needed, else today */
export const SUPERVISOR = (i = 'i') => {
  const on = (day: string) => `(SELECT string_agg(DISTINCT e.name, ', ') FROM deployments d JOIN employees e ON e.id=d.employee_id
    WHERE d.site_id=${i}.site_id AND e.active AND d.from_date<=${day} AND (d.to_date IS NULL OR d.to_date>=${day})
      AND (e.designation ILIKE '%supervisor%' OR EXISTS (SELECT 1 FROM users su WHERE su.employee_id=e.id AND su.role='SUPERVISOR')))`;
  return `COALESCE(${on(`${i}.required_date`)}, ${on('CURRENT_DATE')})`;
};

r.post('/indents', need('indents'), async (req, res) => {
  const siteId = must(num(req.body.site_id), 'Site');
  assertSite(req.user, siteId);
  const reqDate = must(date(req.body.required_date), 'Required date');
  if (reqDate < today()) throw bad('Required date cannot be in the past');
  const ls = lines<any>(req.body.lines);
  const created = await tx(async (c) => {
    await validateIndentLines(c, ls);
    // one indent per supply route: milk and other direct items are split from warehouse items
    const routes = await itemRoutes(c, ls.map((l) => Number(l.item_id)));
    const groups = new Map<string, any[]>();
    for (const l of ls) {
      const route = routes.get(Number(l.item_id)) ?? 'WAREHOUSE';
      groups.set(route, [...(groups.get(route) ?? []), l]);
    }
    const out: { id: number; indent_no: string; route: string }[] = [];
    for (const route of ['WAREHOUSE', 'DIRECT', 'MILK']) {
      const group = groups.get(route);
      if (!group) continue;
      const milk = route === 'MILK';
      if (milk && !hasAccess(req.user, 'milk_indents', 'edit')) throw forbidden('You do not have access to raise milk indents');
      if (milk) checkMilkDay(reqDate);
      const no = await nextDocNo(milk ? 'MILK' : 'IND', c);
      const ind = await one<any>(
        `INSERT INTO indents(indent_no,site_id,required_date,priority,notes,created_by,route,kind,vendor_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [no, siteId, reqDate, req.body.priority ?? 'NORMAL', req.body.notes ?? null, req.user.id, milk ? 'DIRECT' : route, milk ? 'MILK' : 'GENERAL',
          milk ? await onlyVendorFor(c, group.map((l) => Number(l.item_id)), siteId) : null], c);
      for (const l of group) {
        const stock = await stockQty(c, { site_id: siteId }, l.item_id);
        await c.query(`INSERT INTO indent_lines(indent_id,item_id,qty_requested,stock_at_request,remarks) VALUES ($1,$2,$3,$4,$5)`,
          [ind.id, l.item_id, l.qty_requested, stock, l.remarks ?? null]);
      }
      if (req.body.submit !== false) await submitIndent(c, ind, req.user);
      out.push({ id: ind.id, indent_no: no, route });
    }
    return out;
  });
  res.status(201).json({ id: created[0].id, indents: created });
});

r.put('/indents/:id', need('indents'), async (req, res) => {
  await tx(async (c) => {
    const ind = await loadIndent(Number(req.params.id), req.user, c);
    if (ind.status !== 'DRAFT') throw bad('Only draft indents can be edited');
    if (ind.kind === 'MILK') throw bad('Edit this on the Milk indent page');
    const reqDate = must(date(req.body.required_date), 'Required date');
    if (reqDate < today()) throw bad('Required date cannot be in the past');
    const ls = lines<any>(req.body.lines);
    await validateIndentLines(c, ls);
    const routes = await itemRoutes(c, ls.map((l) => Number(l.item_id)));
    const before = new Set((await q<{ item_id: number }>('SELECT item_id FROM indent_lines WHERE indent_id=$1', [ind.id], c)).map((x) => x.item_id));
    if (ls.some((l) => routes.get(Number(l.item_id)) === 'MILK' && !before.has(Number(l.item_id)))) throw bad('Raise milk on the Milk indent page');
    if (ls.some((l) => !before.has(Number(l.item_id)) && (routes.get(Number(l.item_id)) ?? 'WAREHOUSE') !== ind.route))
      throw bad(ind.route === 'DIRECT'
        ? 'This indent is for items supplied direct from the vendor. Raise warehouse items on a separate indent.'
        : 'This indent is for warehouse items. Raise direct-supply items (such as milk) on a separate indent.');
    await c.query('UPDATE indents SET required_date=$2, priority=$3, notes=$4 WHERE id=$1',
      [ind.id, reqDate, req.body.priority ?? 'NORMAL', req.body.notes ?? null]);
    await c.query('DELETE FROM indent_lines WHERE indent_id=$1', [ind.id]);
    for (const l of ls) {
      const stock = await stockQty(c, { site_id: ind.site_id }, l.item_id);
      await c.query(`INSERT INTO indent_lines(indent_id,item_id,qty_requested,stock_at_request,remarks) VALUES ($1,$2,$3,$4,$5)`,
        [ind.id, l.item_id, l.qty_requested, stock, l.remarks ?? null]);
    }
    if (req.body.submit) await submitIndent(c, ind, req.user);
  });
  res.json({ ok: true });
});

/** An admin corrects an indent at any stage: the day it is needed, the note, and each product's quantity.
 *  Products with nothing received can be taken off, and products of the same kind added. Status follows what was received. */
r.put('/indents/:id/admin', async (req, res) => {
  if (req.user.role !== 'ADMIN') throw forbidden('Only an admin can edit an indent once it is submitted');
  await tx(async (c) => {
    const ind = await loadIndent(Number(req.params.id), req.user, c);
    const day = must(date(req.body.required_date), 'Needed on');
    const approvedStage = !['DRAFT', 'PENDING'].includes(ind.status);
    const old = await q<any>(`SELECT l.*, it.name, it.uom FROM indent_lines l JOIN items it ON it.id=l.item_id WHERE l.indent_id=$1`, [ind.id], c);
    const ls = lines<any>(req.body.lines).map((l) => {
      const was = l.id ? old.find((o) => o.id === Number(l.id)) : undefined;
      if (l.id && !was) throw bad('That line is not on this indent');
      const approved = approvedStage && l.qty_approved !== undefined && l.qty_approved !== null && l.qty_approved !== '' ? Number(l.qty_approved) : null;
      return { id: was?.id as number | undefined, item_id: was ? Number(was.item_id) : Number(l.item_id), requested: Number(l.qty_requested), approved, was };
    });
    for (const l of ls) {
      if (!l.item_id || !(l.requested > 0)) throw bad('Each product needs a quantity greater than 0');
      if (l.approved !== null && !(l.approved >= 0)) throw bad('Approved quantity cannot be negative');
    }
    if (new Set(ls.map((l) => l.item_id)).size !== ls.length) throw bad('A product appears twice');
    await assertWholeLitres(c, ls.flatMap((l) => [{ item_id: l.item_id, qty: l.requested }, ...(l.approved !== null ? [{ item_id: l.item_id, qty: l.approved }] : [])]));
    const added = ls.filter((l) => !l.id);
    if (added.length) {
      const routes = await itemRoutes(c, added.map((l) => l.item_id));
      const want = ind.kind === 'MILK' ? 'MILK' : ind.route;
      const wrong = added.filter((l) => (routes.get(l.item_id) ?? 'WAREHOUSE') !== want);
      if (wrong.length) throw bad(ind.kind === 'MILK' ? 'Only milk products can be added to a milk indent' : 'That product is supplied another way, so it goes on a separate indent');
    }
    const changes: string[] = [];
    const removed = old.filter((o) => !ls.some((l) => l.id === o.id));
    for (const o of removed) {
      const used = await one<{ n: number }>('SELECT COUNT(*)::int n FROM site_receipt_lines WHERE indent_line_id=$1', [o.id], c);
      if (Number(o.qty_fulfilled) > 0 || used!.n > 0) throw bad(`${o.name} has been received, so it cannot be taken off. Change its quantity instead.`);
      await c.query('DELETE FROM indent_lines WHERE id=$1', [o.id]);
      changes.push(`${o.name} taken off`);
    }
    const show = (v: unknown, uom: string) => `${Number(v)} ${uom === 'LTR' ? 'L' : uom}`;
    for (const l of ls) {
      if (l.was) {
        const before = { r: Number(l.was.qty_requested), a: l.was.qty_approved === null ? null : Number(l.was.qty_approved) };
        if (before.r === l.requested && before.a === l.approved) continue;
        await c.query('UPDATE indent_lines SET qty_requested=$2, qty_approved=$3 WHERE id=$1', [l.id, l.requested, l.approved]);
        if (before.r !== l.requested) changes.push(`${l.was.name} requested ${show(before.r, l.was.uom)} to ${show(l.requested, l.was.uom)}`);
        if (before.a !== l.approved) changes.push(`${l.was.name} approved ${before.a === null ? 'as requested' : show(before.a, l.was.uom)} to ${l.approved === null ? 'as requested' : show(l.approved, l.was.uom)}`);
      } else {
        await c.query(`INSERT INTO indent_lines(indent_id,item_id,qty_requested,qty_approved,stock_at_request) VALUES ($1,$2,$3,$4,$5)`,
          [ind.id, l.item_id, l.requested, l.approved, await stockQty(c, { site_id: ind.site_id }, l.item_id)]);
        const it = await one<{ name: string; uom: string }>('SELECT name, uom FROM items WHERE id=$1', [l.item_id], c);
        changes.push(`${it?.name} added, ${show(l.requested, it?.uom ?? '')}`);
      }
    }
    if (!ls.length) throw bad('An indent needs at least one product');
    const notes = typeof req.body.notes === 'string' ? req.body.notes.trim() || null : ind.notes;
    const was = String(ind.required_date);
    if (was !== day) changes.unshift(`Needed on ${was} to ${day}`);
    if ((ind.notes ?? null) !== notes) changes.push('Note changed');
    if (!changes.length) return;
    await c.query('UPDATE indents SET required_date=$2, notes=$3 WHERE id=$1', [ind.id, day, notes]);
    await c.query(`INSERT INTO indent_approvals(indent_id,stage,action,comment,user_id) VALUES ($1,$2,'EDIT',$3,$4)`, [ind.id, req.user.role, changes.join('; '), req.user.id]);
    await refreshIndent(c, ind.id);
  });
  res.json({ ok: true });
});

/** An admin corrects a site GRN: date, time, bill number, remarks, and each product's quantity and rate.
 *  The site's stock, the vendor bill and the indent follow. */
r.put('/site-receipts/:id', async (req, res) => {
  if (req.user.role !== 'ADMIN') throw forbidden('Only an admin can edit a GRN');
  const sr = await one<any>('SELECT site_id FROM site_receipts WHERE id=$1', [req.params.id]);
  if (!sr) throw notFound('Site GRN');
  assertSite(req.user, sr.site_id);
  const day = date(req.body.receipt_date);
  if (day && day > today()) throw bad('Receipt date cannot be in the future');
  const time = req.body.receipt_time === undefined ? undefined : req.body.receipt_time ? arrivalTime(req.body.receipt_time, day ?? today()) : null;
  const out = await tx(async (c) => {
    const done = await rewriteSiteReceipt(c, Number(req.params.id), {
    receipt_date: day, receipt_time: time,
    bill_no: req.body.bill_no === undefined ? undefined : String(req.body.bill_no ?? '').trim() || null,
    notes: req.body.notes === undefined ? undefined : remarks(req.body.notes),
    lines: lines<any>(req.body.lines).map((l) => ({ id: Number(l.id), qty: l.qty === undefined ? undefined : Number(l.qty), rate: l.rate === undefined ? undefined : Number(l.rate) })),
    });
    const now = await one<{ indent_id: number; vendor_id: number; notes: string | null }>('SELECT indent_id, vendor_id, notes FROM site_receipts WHERE id=$1', [done.id], c);
    await assertShortExplained(c, now!.indent_id, now!.vendor_id, now!.notes);
    return done;
  });
  res.json(out);
});

/* ======================================= SITE GRN for direct-from-vendor indents */
r.post('/indents/:id/receive', need('dispatch_receive'), async (req, res) => {
  const vendorId = must(num(req.body.vendor_id), 'Vendor');
  const day = date(req.body.receipt_date) ?? today();
  if (day > today()) throw bad('Receipt date cannot be in the future');
  const at = arrivalTime(req.body.receipt_time, day);
  const ls = lines<any>(req.body.lines);
  const out = await tx(async (c) => {
    const ind = await loadIndent(Number(req.params.id), req.user, c);
    if (ind.route !== 'DIRECT') throw bad('Warehouse items arrive on a delivery challan. Receive them from the DC.');
    if (!['APPROVED', 'PARTIAL'].includes(ind.status)) throw bad('This indent is not approved for receiving yet');
    const vendor = await one<{ payment_terms_days: number }>('SELECT payment_terms_days FROM vendors WHERE id=$1', [vendorId], c);
    if (!vendor) throw bad('Unknown vendor');
    const local: boolean = ind.bought_locally;
    if (local && vendorId !== ind.vendor_id) throw bad('This was bought locally, so it is received from Local Vendor. Raise a milk indent for a regular vendor.');
    const mode = req.body.payment_mode ?? 'CASH';
    if (local && !PAY_MODES.includes(mode)) throw bad('Unknown payment mode');
    if (vendorId !== ind.vendor_id) {
      await assertVendorServes(c, vendorId, ind.site_id);
      await assertVendorSupplies(c, vendorId, (await q<{ item_id: number }>('SELECT item_id FROM indent_lines WHERE indent_id=$1 AND id = ANY($2)',
        [ind.id, ls.filter((l) => Number(l.qty)).map((l) => Number(l.indent_line_id))], c)).map((x) => x.item_id));
    }
    const no = await nextDocNo('SGRN', c);
    const sr = await one<{ id: number }>(
      `INSERT INTO site_receipts(receipt_no,receipt_date,indent_id,site_id,vendor_id,bill_no,notes,created_by,receipt_time) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [no, day, ind.id, ind.site_id, vendorId, req.body.bill_no || null, remarks(req.body.notes), req.user.id, at], c);
    const billLines: { item_id: number; qty: number; rate: number; amount: number }[] = [];
    let tax = 0;
    for (const l of ls) {
      const qty = Number(l.qty);
      if (!qty) continue;
      if (!(qty > 0)) throw bad('Quantities must be greater than 0');
      const il = await one<any>(`SELECT il.*, it.name, it.uom, it.gst_rate, it.std_purchase_rate FROM indent_lines il JOIN items it ON it.id=il.item_id
                                 WHERE il.id=$1 AND il.indent_id=$2`, [l.indent_line_id, ind.id], c);
      if (!il) throw bad('That item is not on this indent');
      await assertWholeLitres(c, [{ item_id: il.item_id, qty }]);
      const pending = Number(il.qty_approved ?? il.qty_requested) - Number(il.qty_fulfilled);
      if (qty > pending * 1.1 + 1e-9) throw bad(`${il.name}: received ${qty} but only ${pending} ${il.uom} is pending`);
      // the agreed rate always applies; a rate is only taken from the person receiving when there is none
      const given = l.rate !== undefined && l.rate !== null && l.rate !== '';
      if (local && !(given && Number(l.rate) > 0)) throw bad(`Enter the rate paid for ${il.name}`);
      const rate = (await vendorRate(c, vendorId, il.item_id, day))?.rate ?? (given ? Number(l.rate) : il.std_purchase_rate);
      if (!(rate >= 0)) throw bad('Rate cannot be negative');
      await c.query('INSERT INTO site_receipt_lines(receipt_id,indent_line_id,item_id,qty,rate) VALUES ($1,$2,$3,$4,$5)', [sr!.id, il.id, il.item_id, qty, rate]);
      await postLedger(c, [{ site_id: ind.site_id, txn_date: day, item_id: il.item_id, qty, rate, txn_type: 'GRN', ref_type: 'SITE_GRN', ref_id: sr!.id, created_by: req.user.id }]);
      const amount = Math.round(qty * rate * 100) / 100;
      if (!local) tax += (amount * Number(il.gst_rate ?? 0)) / 100; // a shop price already includes tax
      billLines.push({ item_id: il.item_id, qty, rate, amount });
    }
    if (!billLines.length) throw bad('Enter at least one received quantity');
    const total = billLines.reduce((a, b) => a + b.amount, 0);
    const bill = await one<{ id: number }>(
      `INSERT INTO vendor_bills(bill_no,vendor_id,bill_date,due_date,site_receipt_id,amount,tax_amount) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [req.body.bill_no || no, vendorId, day, local && mode !== 'CREDIT' ? day : addDays(day, vendor.payment_terms_days ?? 30), sr!.id, total, Math.round(tax * 100) / 100], c);
    for (const b of billLines)
      await c.query('INSERT INTO vendor_bill_lines(bill_id,item_id,qty,rate,amount) VALUES ($1,$2,$3,$4,$5)', [bill!.id, b.item_id, b.qty, b.rate, b.amount]);
    if (local && mode !== 'CREDIT')
      await c.query(`INSERT INTO vendor_payments(vendor_id,bill_id,pay_date,amount,mode,reference,notes,created_by) VALUES ($1,$2,$3,$4,$5,$6,'Paid at purchase',$7)`,
        [vendorId, bill!.id, day, total, mode, no, req.user.id]);
    await savePhotos(c, 'site_receipt_id', sr!.id, req.body.photos, req.user.id);
    await refreshIndent(c, ind.id);
    await assertShortExplained(c, ind.id, vendorId, remarks(req.body.notes));
    return { id: sr!.id, receipt_no: no };
  });
  res.status(201).json(out);
});

r.get('/site-receipts/:id', async (req, res) => {
  const sr = await one<any>(
    `SELECT r.*, s.name site_name, s.address site_address, s.city site_city, c.name client_name, v.name vendor_name, v.gstin vendor_gstin,
            v.address vendor_address, i.indent_no, i.kind indent_kind, u.name created_by_name
     FROM site_receipts r JOIN sites s ON s.id=r.site_id JOIN clients c ON c.id=s.client_id JOIN vendors v ON v.id=r.vendor_id
     JOIN indents i ON i.id=r.indent_id LEFT JOIN users u ON u.id=r.created_by WHERE r.id=$1`, [req.params.id]);
  if (!sr) throw notFound('Site GRN');
  assertSite(req.user, sr.site_id);
  if (!canSeeIndent(req.user, sr.indent_kind)) throw forbidden();
  const ls = await q(`SELECT l.*, i.code item_code, i.name item_name, i.uom FROM site_receipt_lines l JOIN items i ON i.id=l.item_id
                      WHERE l.receipt_id=$1 ORDER BY l.id`, [sr.id]);
  // site staff receive goods without seeing what they cost
  const showRates = hasAccess(req.user, 'vendor_rates', 'view') || hasAccess(req.user, 'payables', 'view');
  res.json({ ...sr, lines: showRates ? ls : ls.map(({ rate: _rate, ...l }: any) => l) });
});

r.get('/site-receipts/:id/photos/:photoId', async (req, res) => {
  const sr = await one<any>('SELECT r.id, r.site_id, i.kind indent_kind FROM site_receipts r JOIN indents i ON i.id=r.indent_id WHERE r.id=$1', [req.params.id]);
  if (!sr) throw notFound('Site GRN');
  assertSite(req.user, sr.site_id);
  if (!canSeeIndent(req.user, sr.indent_kind)) throw forbidden();
  await sendPhoto(res, 'site_receipt_id', sr.id, req.params.photoId);
});

r.post('/indents/:id/:action', async (req, res) => {
  const action = req.params.action;
  const comment = req.body?.comment ?? null;
  await tx(async (c) => {
    const ind = await loadIndent(Number(req.params.id), req.user, c);
    const u = req.user;
    const log = (act: string, stage: string) =>
      c.query('INSERT INTO indent_approvals(indent_id,stage,action,comment,user_id) VALUES ($1,$2,$3,$4,$5)', [ind.id, stage, act, comment, u.id]);

    switch (action) {
      case 'submit':
        if (ind.status !== 'DRAFT') throw bad('Indent already submitted');
        if (ind.kind === 'MILK') checkMilkDay(String(ind.required_date));
        await submitIndent(c, ind, u);
        break;
      case 'approve':
      case 'reject':
      case 'send-back': {
        if (ind.status !== 'PENDING') throw bad('Indent is not awaiting approval');
        if (!canDecide(ind, u)) throw forbidden(ind.approver_id ? 'This indent was sent to the person its raiser reports to' : `Awaiting ${ind.current_stage} approval`);
        if (action === 'reject') {
          if (!comment) throw bad('Please give a reason for rejection');
          await c.query(`UPDATE indents SET status='REJECTED', current_stage=NULL, closed_at=now() WHERE id=$1`, [ind.id]);
          await log('REJECT', ind.current_stage);
          break;
        }
        if (action === 'send-back') {
          await c.query(`UPDATE indents SET status='DRAFT', current_stage=NULL WHERE id=$1`, [ind.id]);
          await log('SEND_BACK', ind.current_stage);
          break;
        }
        for (const l of req.body?.lines ?? []) {
          if (l.qty_approved == null || l.qty_approved === '') continue;
          if (Number(l.qty_approved) < 0) throw bad('Approved quantity cannot be negative');
          const line = await one<{ item_id: number }>('SELECT item_id FROM indent_lines WHERE id=$1 AND indent_id=$2', [l.id, ind.id], c);
          if (line) await assertWholeLitres(c, [{ item_id: line.item_id, qty: l.qty_approved }]);
          await c.query('UPDATE indent_lines SET qty_approved=$3 WHERE id=$1 AND indent_id=$2', [l.id, ind.id, l.qty_approved]);
        }
        const ch = await chainFor(ind);
        // milk needs one approval: the raiser's manager, or the Ops Head
        const stage = ind.kind === 'MILK' ? null : nextStage(ch, RANK[ind.current_stage] ?? 0);
        await c.query(`UPDATE indents SET status=$2, current_stage=$3 WHERE id=$1`, [ind.id, stage ? 'PENDING' : 'APPROVED', stage]);
        await log('APPROVE', ind.current_stage);
        break;
      }
      case 'cancel':
        if (!['DRAFT', 'PENDING', 'APPROVED'].includes(ind.status)) throw bad('Only unfulfilled indents can be cancelled');
        if (u.role !== 'ADMIN' && ind.created_by !== u.id && (RANK[u.role] ?? 0) < 3) throw forbidden();
        await c.query(`UPDATE indents SET status='CANCELLED', current_stage=NULL, closed_at=now() WHERE id=$1`, [ind.id]);
        await log('CANCEL', u.role);
        break;
      case 'close':
        if (!['APPROVED', 'PARTIAL', 'FULFILLED'].includes(ind.status)) throw bad('Indent cannot be closed in its current status');
        if (!['ADMIN', 'SCM', 'OPS_HEAD'].includes(u.role)) throw forbidden();
        await c.query(`UPDATE indents SET status='CLOSED', closed_at=now() WHERE id=$1`, [ind.id]);
        await log('CLOSE', u.role);
        break;
      default:
        throw notFound('Action');
    }
    await audit(c, u.id, action.toUpperCase(), 'indents', ind.id, { comment });
  });
  res.json({ ok: true });
});

/* ======================================================== PURCHASE ORDERS */
function vendorScope(req: any, w: Where, col = 'p.vendor_id') {
  if (req.user.role === 'VENDOR') w.add(`${col} = ?`, req.user.vendor_id ?? -1);
}

r.get('/purchase-orders', async (req, res) => {
  const w = new Where();
  vendorScope(req, w);
  const st = req.query.status as string | undefined;
  if (st === 'OPEN') w.add(`p.status IN ('OPEN','PARTIAL')`);
  else if (st) w.add('p.status = ?', st);
  if (req.query.vendor_id) w.add('p.vendor_id = ?', num(req.query.vendor_id));
  if (req.query.from) w.add('p.po_date >= ?', date(req.query.from));
  if (req.query.to) w.add('p.po_date <= ?', date(req.query.to));
  res.json(await q(
    `SELECT p.*, v.name vendor_name, COALESCE(wh.name, s.name) deliver_to, i.indent_no,
            SUM(l.qty_ordered*l.rate) order_value, SUM(l.qty_received*l.rate) received_value,
            SUM(l.qty_ordered) qty_ordered, SUM(l.qty_received) qty_received
     FROM purchase_orders p JOIN vendors v ON v.id=p.vendor_id LEFT JOIN warehouses wh ON wh.id=p.warehouse_id
     LEFT JOIN sites s ON s.id=p.site_id LEFT JOIN indents i ON i.id=p.indent_id LEFT JOIN po_lines l ON l.po_id=p.id
     ${w.sql} GROUP BY p.id, v.name, wh.name, s.name, i.indent_no ORDER BY p.po_date DESC, p.id DESC LIMIT 1000`, w.params));
});

r.get('/purchase-orders/:id', async (req, res) => {
  const w = new Where();
  w.add('p.id = ?', Number(req.params.id));
  vendorScope(req, w);
  const head = await one(
    `SELECT p.*, v.name vendor_name, v.payment_terms_days, v.payment_terms_text, v.gstin vendor_gstin, v.address vendor_address, v.phone vendor_phone,
            COALESCE(wh.name, s.name) deliver_to, COALESCE(wh.address, s.address) deliver_address, i.indent_no
     FROM purchase_orders p JOIN vendors v ON v.id=p.vendor_id LEFT JOIN warehouses wh ON wh.id=p.warehouse_id
     LEFT JOIN sites s ON s.id=p.site_id LEFT JOIN indents i ON i.id=p.indent_id ${w.sql}`, w.params);
  if (!head) throw notFound('Purchase order');
  const [ls, grns] = await Promise.all([
    q(`SELECT l.*, i.code item_code, i.name item_name, i.uom FROM po_lines l JOIN items i ON i.id=l.item_id WHERE po_id=$1 ORDER BY l.id`, [req.params.id]),
    q(`SELECT g.*, u.name created_by_name, ARRAY(SELECT p.id FROM grn_photos p WHERE p.grn_id=g.id ORDER BY p.id) photos,
          (SELECT json_agg(json_build_object('item_name', i.name, 'qty_received', gl.qty_received, 'qty_rejected', gl.qty_rejected, 'rate', gl.rate))
           FROM grn_lines gl JOIN items i ON i.id=gl.item_id WHERE gl.grn_id=g.id) lines
       FROM grns g LEFT JOIN users u ON u.id=g.created_by WHERE po_id=$1 ORDER BY g.id`, [req.params.id]),
  ]);
  res.json({ ...head, lines: ls, grns });
});

r.get('/grns/:id', async (req, res) => {
  const g = await one<any>(
    `SELECT g.*, p.po_no, p.vendor_id, p.site_id, p.warehouse_id, v.name vendor_name, v.gstin vendor_gstin, v.address vendor_address,
            COALESCE(wh.name, s.name) deliver_to, COALESCE(wh.address, s.address) deliver_address, u.name created_by_name
     FROM grns g JOIN purchase_orders p ON p.id=g.po_id JOIN vendors v ON v.id=p.vendor_id LEFT JOIN warehouses wh ON wh.id=p.warehouse_id
     LEFT JOIN sites s ON s.id=p.site_id LEFT JOIN users u ON u.id=g.created_by WHERE g.id=$1`, [req.params.id]);
  if (!g) throw notFound('GRN');
  if (g.site_id) assertSite(req.user, g.site_id);
  if (req.user.role === 'VENDOR' && g.vendor_id !== req.user.vendor_id) throw notFound('GRN');
  const ls = await q(`SELECT gl.*, i.code item_code, i.name item_name, i.uom FROM grn_lines gl JOIN items i ON i.id=gl.item_id
                      WHERE gl.grn_id=$1 ORDER BY gl.id`, [g.id]);
  res.json({ ...g, lines: ls });
});

r.get('/grns/:id/photos/:photoId', async (req, res) => {
  const g = await one<any>('SELECT g.id, p.site_id, p.vendor_id FROM grns g JOIN purchase_orders p ON p.id=g.po_id WHERE g.id=$1', [req.params.id]);
  if (!g || (req.user.role === 'VENDOR' && g.vendor_id !== req.user.vendor_id)) throw notFound('GRN');
  if (g.site_id) assertSite(req.user, g.site_id);
  await sendPhoto(res, 'grn_id', g.id, req.params.photoId);
});

/** Price + MOQ hints for building a PO */
r.get('/purchase-orders-helper/rates', async (req, res) => {
  const vendorId = must(num(req.query.vendor_id), 'vendor_id');
  res.json(await q(
    `SELECT i.id item_id, i.name, i.uom, i.min_order_qty item_moq, i.gst_rate, r.rate, r.min_order_qty vendor_moq, i.std_purchase_rate
     FROM items i LEFT JOIN LATERAL (SELECT rate, min_order_qty FROM vendor_item_rates v WHERE v.vendor_id=$1 AND v.item_id=i.id
       AND v.effective_from<=CURRENT_DATE ORDER BY effective_from DESC LIMIT 1) r ON TRUE WHERE i.active ORDER BY i.name`, [vendorId]));
});

r.post('/purchase-orders', need('purchase_orders'), async (req, res) => {
  const vendorId = must(num(req.body.vendor_id), 'Vendor');
  const whId = num(req.body.warehouse_id) ?? null;
  const siteId = num(req.body.site_id) ?? null;
  if (!whId === !siteId) throw bad('Choose a warehouse or a site to deliver to');
  const ls = lines<any>(req.body.lines);
  const poDate = date(req.body.po_date) ?? today();
  const result = await tx(async (c) => {
    if (siteId) await assertVendorServes(c, vendorId, siteId);
    await assertVendorSupplies(c, vendorId, ls.map((l) => Number(l.item_id)).filter(Boolean));
    const warnings: string[] = [];
    const prepared = [];
    for (const l of ls) {
      const qty = Number(l.qty_ordered);
      if (!l.item_id || !(qty > 0)) throw bad('Each line needs an item and a quantity greater than 0');
      const item = await one<any>('SELECT name, uom, min_order_qty, gst_rate, std_purchase_rate FROM items WHERE id=$1', [l.item_id], c);
      if (!item) throw bad('Unknown item');
      const vr = await vendorRate(c, vendorId, l.item_id, poDate);
      const rate = l.rate !== undefined && l.rate !== '' ? Number(l.rate) : vr?.rate ?? item.std_purchase_rate;
      if (!(rate >= 0)) throw bad('Invalid rate');
      const moq = Math.max(item.min_order_qty ?? 0, vr?.min_order_qty ?? 0);
      if (moq && qty < moq) warnings.push(`${item.name}: ordered ${qty} ${item.uom} is below the minimum order quantity of ${moq}`);
      if (vr && Math.abs(rate - vr.rate) > 0.001) warnings.push(`${item.name}: rate ${rate} differs from the agreed rate ${vr.rate}`);
      prepared.push({ item_id: l.item_id, qty, rate, gst: item.gst_rate });
    }
    if (warnings.length && !req.body.override_warnings) throw bad('Please review the warnings below', { warnings, needs_override: true });
    const no = await nextDocNo('PO', c);
    const v = await one<any>('SELECT lead_time_days FROM vendors WHERE id=$1', [vendorId], c);
    if (!v) throw bad('Unknown vendor');
    const po = await one<any>(
      `INSERT INTO purchase_orders(po_no,vendor_id,po_date,expected_date,warehouse_id,site_id,indent_id,notes,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [no, vendorId, poDate, date(req.body.expected_date) ?? addDays(poDate, v.lead_time_days ?? 2), whId, siteId,
        num(req.body.indent_id) ?? null, req.body.notes ?? null, req.user.id], c);
    for (const p of prepared)
      await c.query('INSERT INTO po_lines(po_id,item_id,qty_ordered,rate,gst_rate) VALUES ($1,$2,$3,$4,$5)', [po.id, p.item_id, p.qty, p.rate, p.gst]);
    if (warnings.length) await audit(c, req.user.id, 'PO_OVERRIDE', 'purchase_orders', po.id, { warnings });
    return { id: po.id, warnings };
  });
  res.status(201).json(result);
});

r.post('/purchase-orders/:id/ack', need('po_ack'), async (req, res) => {
  const w = new Where();
  w.add('id = ?', Number(req.params.id));
  if (req.user.role === 'VENDOR') w.add('vendor_id = ?', req.user.vendor_id ?? -1);
  const row = await one(`UPDATE purchase_orders SET vendor_ack=TRUE ${w.sql} RETURNING id`, w.params);
  if (!row) throw notFound('Purchase order');
  res.json({ ok: true });
});

for (const action of ['cancel', 'close'] as const) {
  r.post(`/purchase-orders/:id/${action}`, need('purchase_orders'), async (req, res) => {
    const po = await one<any>('SELECT * FROM purchase_orders WHERE id=$1', [req.params.id]);
    if (!po) throw notFound('Purchase order');
    if (action === 'cancel') {
      if (po.status !== 'OPEN') throw bad('Only POs with no receipts can be cancelled');
      await q(`UPDATE purchase_orders SET status='CANCELLED' WHERE id=$1`, [po.id]);
    } else {
      if (!['OPEN', 'PARTIAL'].includes(po.status)) throw bad('PO is already closed');
      await q(`UPDATE purchase_orders SET status='CLOSED' WHERE id=$1`, [po.id]);
    }
    res.json({ ok: true });
  });
}

/** Goods receipt against a PO: stock in, PO progress, vendor bill */
r.post('/purchase-orders/:id/grn', need('grn'), async (req, res) => {
  const ls = lines<any>(req.body.lines);
  const grnDate = date(req.body.grn_date) ?? today();
  const at = arrivalTime(req.body.grn_time, grnDate);
  const out = await tx(async (c) => {
    const po = await one<any>('SELECT * FROM purchase_orders WHERE id=$1 FOR UPDATE', [req.params.id], c);
    if (!po) throw notFound('Purchase order');
    if (!['OPEN', 'PARTIAL'].includes(po.status)) throw bad('This PO is not open for receiving');
    if (po.site_id) assertSite(req.user, po.site_id);
    else if (req.user.siteIds !== null) throw forbidden('Only warehouse or supply chain staff can receive into the warehouse');
    const no = await nextDocNo('GRN', c);
    const g = await one<any>('INSERT INTO grns(grn_no,po_id,grn_date,vendor_invoice_no,notes,created_by,grn_time) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [no, po.id, grnDate, req.body.vendor_invoice_no ?? null, remarks(req.body.notes), req.user.id, at], c);
    const billLines: any[] = [];
    let tax = 0;
    for (const l of ls) {
      const accepted = Number(l.qty_received ?? 0);
      const rejected = Number(l.qty_rejected ?? 0);
      if (accepted < 0 || rejected < 0) throw bad('Quantities cannot be negative');
      if (!accepted && !rejected) continue;
      const pl = await one<any>('SELECT * FROM po_lines WHERE id=$1 AND po_id=$2', [l.po_line_id, po.id], c);
      if (!pl) throw bad('PO line not found');
      const pending = pl.qty_ordered - pl.qty_received;
      if (accepted > pending * 1.1 + 1e-9) throw bad(`Received quantity exceeds pending quantity (${pending}) by more than 10%`);
      await c.query(`INSERT INTO grn_lines(grn_id,po_line_id,item_id,qty_received,qty_rejected,rate,batch_no,expiry_date)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [g.id, pl.id, pl.item_id, accepted, rejected, pl.rate, l.batch_no || null, l.expiry_date || null]);
      await c.query('UPDATE po_lines SET qty_received = qty_received + $2 WHERE id=$1', [pl.id, accepted]);
      await postLedger(c, [{ warehouse_id: po.warehouse_id, site_id: po.site_id, txn_date: grnDate, item_id: pl.item_id, qty: accepted,
        rate: pl.rate, txn_type: 'GRN', ref_type: 'GRN', ref_id: g.id, created_by: req.user.id }]);
      if (accepted > 0) {
        const amt = Math.round(accepted * pl.rate * 100) / 100;
        billLines.push({ item_id: pl.item_id, qty: accepted, rate: pl.rate, amount: amt });
        tax += (amt * (pl.gst_rate ?? 0)) / 100;
      }
    }
    if (!billLines.length) throw bad('Enter at least one received quantity');
    const agg = await one<any>('SELECT SUM(qty_ordered) o, SUM(qty_received) r FROM po_lines WHERE po_id=$1', [po.id], c);
    await c.query('UPDATE purchase_orders SET status=$2 WHERE id=$1', [po.id, agg.r >= agg.o - 1e-9 ? 'RECEIVED' : 'PARTIAL']);
    const v = await one<any>('SELECT payment_terms_days FROM vendors WHERE id=$1', [po.vendor_id], c);
    const amount = billLines.reduce((s, x) => s + x.amount, 0);
    const bill = await one<any>(
      `INSERT INTO vendor_bills(bill_no,vendor_id,bill_date,due_date,grn_id,amount,tax_amount) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [req.body.vendor_invoice_no || no, po.vendor_id, grnDate, addDays(grnDate, v?.payment_terms_days ?? 30), g.id, amount, Math.round(tax * 100) / 100], c);
    for (const b of billLines)
      await c.query('INSERT INTO vendor_bill_lines(bill_id,item_id,qty,rate,amount) VALUES ($1,$2,$3,$4,$5)', [bill.id, b.item_id, b.qty, b.rate, b.amount]);
    await savePhotos(c, 'grn_id', g.id, req.body.photos, req.user.id);
    if (po.indent_id) await refreshIndent(c, po.indent_id);
    return { id: g.id, grn_no: no, bill_id: bill.id };
  });
  res.status(201).json(out);
});

/* ========================================================= LOCAL PURCHASE */
r.get('/local-purchases', async (req, res) => {
  const w = new Where();
  if (req.user.siteIds !== null) w.add('lp.site_id = ANY(?)', req.user.siteIds);
  if (req.query.site_id) w.add('lp.site_id = ?', num(req.query.site_id));
  if (req.query.region_id) w.add('s.region_id = ?', num(req.query.region_id));
  if (req.query.client_id) w.add('s.client_id = ?', num(req.query.client_id));
  if (req.query.from) w.add('lp.purchase_date >= ?', date(req.query.from));
  if (req.query.to) w.add('lp.purchase_date <= ?', date(req.query.to));
  res.json(await q(
    `SELECT lp.*, v.name vendor_name, COALESCE(s.name, wh.name) location_name, ARRAY(SELECT p.id FROM grn_photos p WHERE p.lp_id=lp.id ORDER BY p.id) photos, c.name client_name, i.indent_no, u.name created_by_name,
            (SELECT SUM(qty*rate) FROM local_purchase_lines WHERE lp_id=lp.id) amount,
            (SELECT json_agg(json_build_object('item_name', it.name, 'qty', l.qty, 'rate', l.rate, 'uom', it.uom))
               FROM local_purchase_lines l JOIN items it ON it.id=l.item_id WHERE l.lp_id=lp.id) lines
     FROM local_purchases lp JOIN vendors v ON v.id=lp.vendor_id LEFT JOIN sites s ON s.id=lp.site_id
     LEFT JOIN clients c ON c.id=s.client_id LEFT JOIN warehouses wh ON wh.id=lp.warehouse_id
     LEFT JOIN indents i ON i.id=lp.indent_id LEFT JOIN users u ON u.id=lp.created_by
     ${w.sql} ORDER BY lp.purchase_date DESC, lp.id DESC LIMIT 1000`, w.params));
});

interface LocalBuy { siteId: number | null; whId?: number | null; indentId: number | null; day: string; at?: string | null; body: any; lines: any[] }

/** Local purchases come from whichever shop is near the site, so they are all recorded under one vendor */
export async function localVendor(c: PoolClient): Promise<{ id: number; payment_terms_days: number }> {
  const find = () => one<{ id: number; payment_terms_days: number }>(`SELECT id, payment_terms_days FROM vendors WHERE lower(name)='local vendor' ORDER BY active DESC, id LIMIT 1`, [], c);
  const known = await find();
  if (known) return known;
  await c.query(`INSERT INTO vendors(code,name,vendor_type,payment_terms_days,lead_time_days) VALUES ('LOCAL-VENDOR','Local Vendor','LOCAL_MARKET',0,0) ON CONFLICT DO NOTHING`);
  return must((await find()) ?? undefined, 'Local Vendor');
}

/** Records goods bought from a shop: stock, the bill, and its payment unless it is to be paid later */
async function recordLocalPurchase(c: PoolClient, user: AuthUser, { siteId, whId = null, indentId, day, at = null, body, lines: ls }: LocalBuy) {
  const mode = body.payment_mode ?? 'CASH';
  if (!PAY_MODES.includes(mode)) throw bad('Unknown payment mode');
  const { id: vendorId, payment_terms_days: terms } = await localVendor(c);
  const no = await nextDocNo('LP', c);
  const lp = await one<any>(
    `INSERT INTO local_purchases(lp_no,purchase_date,vendor_id,site_id,warehouse_id,indent_id,reason,bill_no,payment_mode,purchased_by,notes,created_by,purchase_time)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [no, day, vendorId, siteId, whId, indentId, body.reason ?? 'SHORTAGE', body.bill_no || null, mode,
      body.purchased_by ?? user.name, body.notes ?? null, user.id, at], c);
  await assertWholeLitres(c, ls);
  let amount = 0;
  const billLines = [];
  for (const l of ls) {
    const qty = Number(l.qty);
    const rate = Number(l.rate);
    if (!l.item_id || !(qty > 0) || l.rate === '' || l.rate == null || !(rate >= 0)) throw bad('Each line needs an item, quantity and rate');
    await c.query('INSERT INTO local_purchase_lines(lp_id,item_id,qty,rate) VALUES ($1,$2,$3,$4)', [lp.id, l.item_id, qty, rate]);
    await postLedger(c, [{ site_id: siteId, warehouse_id: whId, txn_date: day, item_id: l.item_id, qty, rate, txn_type: 'LOCAL_PURCHASE',
      ref_type: 'LOCAL_PURCHASE', ref_id: lp.id, created_by: user.id }]);
    const amt = Math.round(qty * rate * 100) / 100;
    amount += amt;
    billLines.push({ item_id: l.item_id, qty, rate, amt });
  }
  const bill = await one<any>(
    `INSERT INTO vendor_bills(bill_no,vendor_id,bill_date,due_date,lp_id,amount) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [body.bill_no || no, vendorId, day, mode === 'CREDIT' ? addDays(day, terms ?? 0) : day, lp.id, amount], c);
  for (const b of billLines)
    await c.query('INSERT INTO vendor_bill_lines(bill_id,item_id,qty,rate,amount) VALUES ($1,$2,$3,$4,$5)', [bill.id, b.item_id, b.qty, b.rate, b.amt]);
  if (mode !== 'CREDIT' && amount > 0)
    await c.query(`INSERT INTO vendor_payments(vendor_id,bill_id,pay_date,amount,mode,reference,notes,created_by)
                   VALUES ($1,$2,$3,$4,$5,$6,'Paid at purchase',$7)`, [vendorId, bill.id, day, amount, mode, no, user.id]);
  if (indentId) await refreshIndent(c, indentId);
  return { id: lp.id as number, lp_no: no };
}

r.post('/local-purchases', need('local_purchases'), async (req, res) => {
  const siteId = num(req.body.site_id) ?? null;
  const whId = num(req.body.warehouse_id) ?? null;
  if (!siteId === !whId) throw bad('Choose a site or warehouse');
  if (siteId) assertSite(req.user, siteId);
  const day = date(req.body.purchase_date) ?? today();
  if (day > today()) throw bad('Purchase date cannot be in the future');
  const ls = lines<any>(req.body.lines);
  const out = await tx((c) => recordLocalPurchase(c, req.user, { siteId, whId, indentId: num(req.body.indent_id) ?? null, day, body: req.body, lines: ls }));
  res.status(201).json({ id: out.id });
});

r.get('/local-purchases/:id/photos/:photoId', async (req, res) => {
  const lp = await one<any>('SELECT id, site_id FROM local_purchases WHERE id=$1', [req.params.id]);
  if (!lp) throw notFound('Local purchase');
  if (lp.site_id) assertSite(req.user, lp.site_id);
  await sendPhoto(res, 'lp_id', lp.id, req.params.photoId);
});

/* =============================================================== DISPATCH */
r.get('/dispatches', async (req, res) => {
  const w = siteFilters(req, new Where());
  if (req.query.status) w.add('d.status = ?', req.query.status);
  if (req.query.from) w.add('d.dispatch_date >= ?', date(req.query.from));
  if (req.query.to) w.add('d.dispatch_date <= ?', date(req.query.to));
  res.json(await q(
    `SELECT d.*, s.name site_name, c.name client_name, wh.name warehouse_name, i.indent_no,
            SUM(l.qty_dispatched) qty_dispatched, SUM(l.qty_received) qty_received,
            SUM(l.qty_dispatched*l.sale_rate) sale_value, SUM(l.qty_dispatched*l.cost_rate) cost_value
     FROM dispatches d JOIN sites s ON s.id=d.site_id JOIN clients c ON c.id=s.client_id JOIN warehouses wh ON wh.id=d.warehouse_id
     LEFT JOIN indents i ON i.id=d.indent_id LEFT JOIN dispatch_lines l ON l.dispatch_id=d.id
     ${w.sql} GROUP BY d.id, s.name, c.name, wh.name, i.indent_no ORDER BY d.dispatch_date DESC, d.id DESC LIMIT 1000`, w.params));
});

r.get('/dispatches/:id', async (req, res) => {
  const d = await one<any>(
    `SELECT d.*, s.name site_name, s.address site_address, s.city site_city, c.name client_name, c.gstin client_gstin,
            wh.name warehouse_name, wh.address warehouse_address, i.indent_no, u.name received_by_name, cu.name created_by_name, au.name approved_by_name
     FROM dispatches d JOIN sites s ON s.id=d.site_id JOIN clients c ON c.id=s.client_id JOIN warehouses wh ON wh.id=d.warehouse_id
     LEFT JOIN indents i ON i.id=d.indent_id LEFT JOIN users u ON u.id=d.received_by LEFT JOIN users cu ON cu.id=d.created_by
     LEFT JOIN users au ON au.id=d.approved_by WHERE d.id=$1`, [req.params.id]);
  if (!d) throw notFound('Dispatch');
  assertSite(req.user, d.site_id);
  const ls = await q(`SELECT l.*, i.code item_code, i.name item_name, i.uom FROM dispatch_lines l JOIN items i ON i.id=l.item_id
                      WHERE dispatch_id=$1 ORDER BY l.id`, [d.id]);
  res.json({ ...d, lines: ls, photos: await photoIds('dispatch_id', d.id) });
});

r.get('/dispatches/:id/photos/:photoId', async (req, res) => {
  const d = await one<any>('SELECT id, site_id FROM dispatches WHERE id=$1', [req.params.id]);
  if (!d) throw notFound('Dispatch');
  assertSite(req.user, d.site_id);
  await sendPhoto(res, 'dispatch_id', d.id, req.params.photoId);
});

/** A delivery challan is raised against an approved warehouse indent (partial quantities allowed) and waits for the SCM Manager */
r.post('/dispatches', need('dispatches'), async (req, res) => {
  const whId = must(num(req.body.warehouse_id), 'Warehouse');
  let siteId = num(req.body.site_id);
  const d = date(req.body.dispatch_date) ?? today();
  const ls = lines<any>(req.body.lines);
  const out = await tx(async (c) => {
    const indentId = num(req.body.indent_id) ?? null;
    let indentLines: any[] = [];
    if (indentId) {
      const ind = await one<any>('SELECT site_id, status, route FROM indents WHERE id=$1 FOR UPDATE', [indentId], c);
      if (!ind) throw bad('Indent not found');
      if (siteId && ind.site_id !== siteId) throw bad('Indent does not belong to this site');
      siteId = ind.site_id;
      if (ind.route !== 'WAREHOUSE') throw bad('This indent is supplied direct from the vendor, not from the warehouse');
      if (!['APPROVED', 'PARTIAL'].includes(ind.status)) throw bad('Indent is not approved for fulfilment');
      indentLines = await q(`SELECT il.*, it.name item_name, it.uom FROM indent_lines il JOIN items it ON it.id=il.item_id WHERE il.indent_id=$1`, [indentId], c);
    }
    const site = siteId ? await one<any>('SELECT client_id FROM sites WHERE id=$1', [siteId], c) : undefined;
    if (!site) throw bad('Choose the site to deliver to');
    const no = await nextDocNo('DC', c);
    const disp = await one<any>(
      `INSERT INTO dispatches(dispatch_no,dispatch_date,warehouse_id,site_id,indent_id,vehicle_no,driver_name,notes,created_by,status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'PENDING_APPROVAL') RETURNING id`,
      [no, d, whId, siteId, indentId, req.body.vehicle_no ?? null, req.body.driver_name ?? null, req.body.notes ?? null, req.user.id], c);
    let count = 0;
    for (const l of ls) {
      const qty = Number(l.qty_dispatched);
      if (!qty) continue;
      if (!(qty > 0)) throw bad('Quantity must be greater than 0');
      let itemId = Number(l.item_id);
      let indentLineId: number | null = null;
      if (indentId) {
        const il = indentLines.find((x) => x.id === Number(l.indent_line_id)) ?? indentLines.find((x) => x.item_id === itemId);
        if (!il) throw bad('That item is not on the indent');
        const remaining = Number(il.qty_approved ?? il.qty_requested) - Number(il.qty_fulfilled);
        if (qty > remaining + 1e-9) throw bad(`${il.item_name}: only ${remaining} ${il.uom} is still to be sent on this indent`);
        itemId = il.item_id;
        indentLineId = il.id;
        il.qty_fulfilled = Number(il.qty_fulfilled) + qty;
      }
      await ensureStock(c, { warehouse_id: whId }, itemId, qty, 'the warehouse');
      const cost = await avgCost(c, { warehouse_id: whId }, itemId);
      const sale = l.sale_rate !== undefined && l.sale_rate !== '' ? Number(l.sale_rate) : await clientRate(c, site.client_id, itemId, d);
      await c.query(`INSERT INTO dispatch_lines(dispatch_id,item_id,indent_line_id,qty_dispatched,cost_rate,sale_rate) VALUES ($1,$2,$3,$4,$5,$6)`,
        [disp.id, itemId, indentLineId, qty, cost, sale]);
      count++;
    }
    if (!count) throw bad('Enter at least one quantity to send');
    if (indentId) await refreshIndent(c, indentId);
    return { id: disp.id, dispatch_no: no };
  });
  res.status(201).json(out);
});

/** The SCM Manager approves a DC; only then does stock leave the warehouse */
r.post('/dispatches/:id/approve', need('dc_approve'), async (req, res) => {
  await tx(async (c) => {
    const d = await one<any>('SELECT * FROM dispatches WHERE id=$1 FOR UPDATE', [req.params.id], c);
    if (!d) throw notFound('Delivery challan');
    if (d.status !== 'PENDING_APPROVAL') throw bad('This DC is not awaiting approval');
    const day = today();
    for (const l of await q<any>('SELECT * FROM dispatch_lines WHERE dispatch_id=$1', [d.id], c)) {
      await ensureStock(c, { warehouse_id: d.warehouse_id }, l.item_id, Number(l.qty_dispatched), 'the warehouse');
      const cost = await avgCost(c, { warehouse_id: d.warehouse_id }, l.item_id);
      await c.query('UPDATE dispatch_lines SET cost_rate=$2 WHERE id=$1', [l.id, cost]);
      await postLedger(c, [{ warehouse_id: d.warehouse_id, txn_date: day, item_id: l.item_id, qty: -Number(l.qty_dispatched), rate: cost,
        txn_type: 'DISPATCH_OUT', ref_type: 'DISPATCH', ref_id: d.id, created_by: req.user.id }]);
    }
    await c.query(`UPDATE dispatches SET status='IN_TRANSIT', dispatch_date=$2, approved_by=$3, approved_at=now() WHERE id=$1`, [d.id, day, req.user.id]);
  });
  res.json({ ok: true });
});

r.post('/dispatches/:id/reject', need('dc_approve'), async (req, res) => {
  const reason = String(req.body?.reason ?? '').trim();
  if (!reason) throw bad('Please give a reason');
  await tx(async (c) => {
    const d = await one<any>('SELECT * FROM dispatches WHERE id=$1 FOR UPDATE', [req.params.id], c);
    if (!d) throw notFound('Delivery challan');
    if (d.status !== 'PENDING_APPROVAL') throw bad('This DC is not awaiting approval');
    await c.query(`UPDATE dispatches SET status='CANCELLED', reject_reason=$2, approved_by=$3, approved_at=now() WHERE id=$1`, [d.id, reason, req.user.id]);
    if (d.indent_id) await refreshIndent(c, d.indent_id);
  });
  res.json({ ok: true });
});

r.post('/dispatches/:id/receive', need('dispatch_receive'), async (req, res) => {
  const out = await tx(async (c) => {
    const d = await one<any>('SELECT d.*, s.client_id FROM dispatches d JOIN sites s ON s.id=d.site_id WHERE d.id=$1 FOR UPDATE OF d', [req.params.id], c);
    if (!d) throw notFound('Dispatch');
    assertSite(req.user, d.site_id);
    if (d.status === 'PENDING_APPROVAL') throw bad('This DC is waiting for the SCM Manager to approve it');
    if (d.status !== 'IN_TRANSIT') throw bad('This DC has already been received or cancelled');
    const recvDate = date(req.body.received_date) ?? today();
    const at = arrivalTime(req.body.received_time, recvDate);
    const given = new Map<number, number>((req.body.lines ?? []).map((l: any) => [Number(l.id), Number(l.qty_received)]));
    const ls = await q<any>('SELECT * FROM dispatch_lines WHERE dispatch_id=$1', [d.id], c);
    const invLines: any[] = [];
    let tax = 0;
    for (const l of ls) {
      const recv = given.has(l.id) ? given.get(l.id)! : l.qty_dispatched;
      if (!(recv >= 0) || recv > l.qty_dispatched + 1e-9) throw bad('Received quantity must be between 0 and the dispatched quantity');
      await c.query('UPDATE dispatch_lines SET qty_received=$2 WHERE id=$1', [l.id, recv]);
      await postLedger(c, [{ site_id: d.site_id, txn_date: recvDate, item_id: l.item_id, qty: recv, rate: l.cost_rate, txn_type: 'DISPATCH_IN',
        ref_type: 'DISPATCH', ref_id: d.id, created_by: req.user.id }]);
      if (recv > 0) {
        const amt = Math.round(recv * l.sale_rate * 100) / 100;
        const gst = await one<any>('SELECT gst_rate FROM items WHERE id=$1', [l.item_id], c);
        tax += (amt * (gst?.gst_rate ?? 0)) / 100;
        invLines.push({ item_id: l.item_id, qty: recv, rate: l.sale_rate, amount: amt });
      }
    }
    await c.query(`UPDATE dispatches SET status='RECEIVED', received_date=$2, received_by=$3, received_time=$4 WHERE id=$1`, [d.id, recvDate, req.user.id, at]);
    await savePhotos(c, 'dispatch_id', d.id, req.body.photos, req.user.id);
    let invoiceId: number | null = null;
    const amount = invLines.reduce((s, x) => s + x.amount, 0);
    if (amount > 0) {
      const termsDays = await customerTermsDays(c, d.client_id);
      const no = await nextDocNo('INV', c);
      const inv = await one<any>(
        `INSERT INTO client_invoices(invoice_no,client_id,site_id,dispatch_id,invoice_date,due_date,amount,tax_amount)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [no, d.client_id, d.site_id, d.id, recvDate, addDays(recvDate, termsDays), amount, Math.round(tax * 100) / 100], c);
      for (const x of invLines)
        await c.query('INSERT INTO client_invoice_lines(invoice_id,item_id,qty,rate,amount) VALUES ($1,$2,$3,$4,$5)', [inv.id, x.item_id, x.qty, x.rate, x.amount]);
      invoiceId = inv.id;
    }
    return { invoice_id: invoiceId };
  });
  res.json({ ok: true, ...out });
});

r.post('/dispatches/:id/cancel', need('dispatches'), async (req, res) => {
  await tx(async (c) => {
    const d = await one<any>('SELECT * FROM dispatches WHERE id=$1 FOR UPDATE', [req.params.id], c);
    if (!d) throw notFound('Dispatch');
    if (!['IN_TRANSIT', 'PENDING_APPROVAL'].includes(d.status)) throw bad('Only DCs that have not been received can be cancelled');
    await c.query(`DELETE FROM stock_ledger WHERE ref_type='DISPATCH' AND ref_id=$1`, [d.id]);
    await c.query(`UPDATE dispatches SET status='CANCELLED' WHERE id=$1`, [d.id]);
    if (d.indent_id) await refreshIndent(c, d.indent_id);
    await audit(c, req.user.id, 'CANCEL', 'dispatches', d.id);
  });
  res.json({ ok: true });
});

export default r;
