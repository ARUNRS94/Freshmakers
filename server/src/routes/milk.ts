import { Router } from 'express';
import type { PoolClient } from 'pg';
import { q, one, tx, Where, nextDocNo } from '../lib/db.js';
import { need, assertSite, hasAccess, siteFilters } from '../lib/auth.js';
import { bad, date, forbidden, lines, must, num, today } from '../lib/http.js';
import { APPROVED_BY, audit, stockQty } from '../lib/stock.js';
import { APPROVER_NAME, canDecide, checkMilkDay, loadIndent, localVendor, onlyVendorFor, SITE_VENDORS, submitIndent, SUPERVISOR } from './operations.js';

const r = Router();

/** Milk indents with their products; quantities are in litres */
r.get('/milk/indents', async (req, res) => {
  // like siteFilters, but whoever an indent was sent to for approval sees it too
  const w = new Where();
  const { region_id, client_id, site_id } = req.query as Record<string, string | undefined>;
  if (region_id) w.add('s.region_id = ?', Number(region_id));
  if (client_id) w.add('s.client_id = ?', Number(client_id));
  if (site_id) w.add('s.id = ?', Number(site_id));
  if (req.user.siteIds !== null) w.add('(s.id = ANY(?) OR i.approver_id = ?)', req.user.siteIds, req.user.id);
  if (req.query.mine === 'true') w.add(`i.status = 'PENDING' AND ${req.user.role === 'ADMIN' ? 'TRUE' : '(i.approver_id = ? OR (i.approver_id IS NULL AND i.current_stage = ?))'}`, ...(req.user.role === 'ADMIN' ? [] : [req.user.id, req.user.role]));
  w.add(`i.kind = 'MILK'`);
  const st = String(req.query.status ?? '');
  if (st === 'APPROVED') w.add(`i.status IN ('APPROVED','PARTIAL','FULFILLED','CLOSED')`);
  else if (st) w.add('i.status = ?', st);
  // the vendor on the indent or who delivered; with none on the indent, also whoever is mapped to its site
  if (req.query.vendor_id) w.add(`?::int = ANY(i.vendor_id || ARRAY(SELECT sr.vendor_id FROM site_receipts sr WHERE sr.indent_id=i.id)
    || CASE WHEN i.vendor_id IS NULL THEN ARRAY(SELECT (m->>'id')::int FROM json_array_elements(${SITE_VENDORS}) m) END)`, num(req.query.vendor_id));
  if (req.query.from) w.add('i.required_date >= ?', date(req.query.from));
  if (req.query.to) w.add('i.required_date <= ?', date(req.query.to));
  res.json(await q(
    `SELECT i.id, i.indent_no, i.indent_date, i.required_date, i.status, i.current_stage, i.approver_id, ${APPROVER_NAME()} approver_name, i.notes, i.site_id, i.vendor_id,
            s.code site_code, s.name site_name, c.name client_name, ${SUPERVISOR()} supervisor_name, to_char(i.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') applied_at,
            COALESCE(v.name, (SELECT string_agg(DISTINCT rv.name, ', ') FROM site_receipts sr JOIN vendors rv ON rv.id=sr.vendor_id WHERE sr.indent_id=i.id)) vendor_name, v.vendor_type, v.phone vendor_phone, v.address vendor_address, ${SITE_VENDORS} site_vendors,
            u.name created_by_name, ap.name approved_by_name, l.lines, l.total_qty
     FROM indents i JOIN sites s ON s.id=i.site_id JOIN clients c ON c.id=s.client_id
     LEFT JOIN vendors v ON v.id=i.vendor_id LEFT JOIN users u ON u.id=i.created_by
     ${APPROVED_BY}
     LEFT JOIN LATERAL (SELECT SUM(COALESCE(x.qty_approved, x.qty_requested)) total_qty,
         json_agg(json_build_object('item_id', x.item_id, 'item_name', it.name, 'qty', COALESCE(x.qty_approved, x.qty_requested),
           'qty_requested', x.qty_requested, 'qty_fulfilled', x.qty_fulfilled) ORDER BY it.name) lines
       FROM indent_lines x JOIN items it ON it.id=x.item_id WHERE x.indent_id=i.id) l ON TRUE
     ${w.sql} ORDER BY i.required_date DESC, v.name NULLS LAST, s.code, i.id LIMIT 2000`, w.params));
});

/** Checks the date and products of a milk indent. The site does not choose a vendor: it is filled in when only one supplies
 *  everything asked for to that site, and otherwise chosen on the site GRN when the milk arrives. */
async function readBody(c: PoolClient, body: any, siteId: number) {
  const day = must(date(body.required_date), 'Required date');
  checkMilkDay(day);
  const ls = lines<any>(body.lines).map((l) => ({ item_id: Number(l.item_id), qty: Number(l.qty) }));
  if (ls.some((l) => !l.item_id || !(l.qty > 0))) throw bad('Each milk product needs a quantity greater than 0');
  const ids = ls.map((l) => l.item_id);
  if (new Set(ids).size !== ids.length) throw bad('A milk product appears twice');
  if (ls.some((l) => !Number.isInteger(l.qty))) throw bad('Milk is ordered in whole litres, without ml');
  const milk = await q<{ id: number }>('SELECT id FROM items WHERE id = ANY($1) AND is_milk AND active', [ids], c);
  if (milk.length !== ids.length) throw bad('Only milk products can go on a milk indent');
  // a site with vendors mapped to it orders only what they supply; a vendor with no products listed supplies any
  const wrong = await q<{ name: string }>(
    `WITH mapped AS (SELECT v.id FROM vendors v JOIN vendor_sites vs ON vs.vendor_id=v.id AND vs.site_id=$2 WHERE v.active)
     SELECT i.name FROM items i WHERE i.id = ANY($1) AND EXISTS (SELECT 1 FROM mapped)
       AND NOT EXISTS (SELECT 1 FROM mapped m WHERE NOT EXISTS (SELECT 1 FROM vendor_items x WHERE x.vendor_id=m.id)
         OR EXISTS (SELECT 1 FROM vendor_items x WHERE x.vendor_id=m.id AND x.item_id=i.id)) ORDER BY i.name`, [ids, siteId], c);
  if (wrong.length) throw bad(`The milk vendor for this site does not supply ${wrong.map((x) => x.name).join(', ')}`);
  return { vendorId: await onlyVendorFor(c, ids, siteId), day, ls };
}

async function saveLines(c: PoolClient, indentId: number, siteId: number, ls: { item_id: number; qty: number }[]) {
  await c.query('DELETE FROM indent_lines WHERE indent_id=$1', [indentId]);
  for (const l of ls)
    await c.query('INSERT INTO indent_lines(indent_id,item_id,qty_requested,stock_at_request) VALUES ($1,$2,$3,$4)',
      [indentId, l.item_id, l.qty, await stockQty(c, { site_id: siteId }, l.item_id)]);
}

/** A milk order for a site. With `local` it is bought from a nearby shop today: approved at once, under Local Vendor */
r.post('/milk/indents', need('milk_indents', 'view'), async (req, res) => {
  const local = req.body.local === true;
  if (!hasAccess(req.user, local ? 'buy_locally' : 'milk_indents', 'edit')) throw forbidden(`You do not have access to ${local ? 'buy locally' : 'raise milk indents'}`);
  const siteId = must(num(req.body.site_id), 'Site');
  assertSite(req.user, siteId);
  const out = await tx(async (c) => {
    const { vendorId, day, ls } = await readBody(c, local ? { ...req.body, required_date: today() } : req.body, siteId);
    const ind = (await one<any>(
      `INSERT INTO indents(indent_no,site_id,vendor_id,required_date,notes,created_by,route,kind) VALUES ($1,$2,$3,$4,$5,$6,'DIRECT','MILK') RETURNING *`,
      [await nextDocNo(local ? 'LOC' : 'MILK', c), siteId, local ? (await localVendor(c)).id : vendorId, day, req.body.notes || null, req.user.id], c))!;
    await saveLines(c, ind.id, siteId, ls);
    if (local) {
      await c.query(`UPDATE indents SET status='APPROVED' WHERE id=$1`, [ind.id]);
      await c.query(`INSERT INTO indent_approvals(indent_id,stage,action,comment,user_id) VALUES ($1,$2,'SUBMIT','Bought locally, no approval needed',$3)`, [ind.id, req.user.role, req.user.id]);
    } else if (req.body.submit !== false) await submitIndent(c, ind, req.user);
    return { id: ind.id, indent_no: ind.indent_no };
  });
  res.status(201).json(out);
});

r.put('/milk/indents/:id', need('milk_indents'), async (req, res) => {
  await tx(async (c) => {
    const ind = await loadIndent(Number(req.params.id), req.user, c);
    if (ind.kind !== 'MILK') throw bad('This is not a milk indent');
    if (ind.status !== 'DRAFT') throw bad('Only draft indents can be edited');
    const { vendorId, day, ls } = await readBody(c, req.body, ind.site_id);
    await c.query('UPDATE indents SET vendor_id=$2, required_date=$3, notes=$4 WHERE id=$1', [ind.id, vendorId, day, req.body.notes || null]);
    await saveLines(c, ind.id, ind.site_id, ls);
    if (req.body.submit) await submitIndent(c, ind, req.user);
  });
  res.json({ ok: true });
});

/** Ops Head approves several milk indents in one go; all or none */
r.post('/milk/approve', need('milk_indents', 'view'), async (req, res) => {
  const ids = [...new Set(lines<any>(req.body.ids, 'indents').map(Number))].sort((a, b) => a - b);
  await tx(async (c) => {
    for (const id of ids) {
      const ind = await loadIndent(id, req.user, c);
      if (ind.kind !== 'MILK') throw bad(`${ind.indent_no} is not a milk indent`);
      if (ind.status !== 'PENDING') throw bad(`${ind.indent_no} is no longer waiting for approval. Refresh the list.`);
      if (!canDecide(ind, req.user)) throw forbidden(ind.approver_id ? `${ind.indent_no} was sent to the person its raiser reports to` : 'Milk indents are approved by the Ops Head');
      await c.query(`UPDATE indents SET status='APPROVED', current_stage=NULL WHERE id=$1`, [id]);
      await c.query(`INSERT INTO indent_approvals(indent_id,stage,action,user_id) VALUES ($1,$2,'APPROVE',$3)`, [id, ind.current_stage, req.user.id]);
      await audit(c, req.user.id, 'APPROVE', 'indents', id);
    }
  });
  res.json({ approved: ids.length });
});

export default r;
