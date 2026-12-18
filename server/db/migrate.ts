import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, tx } from '../src/lib/db.js';
import { rewriteSiteReceipt } from '../src/lib/receipts.js';
import { refreshIndent } from '../src/lib/stock.js';
import { MODULES, type ModuleDef } from '../src/lib/access.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Adds any module a built-in role has no row for. Existing rows keep whatever an admin chose. */
async function syncAccessDefaults() {
  const roles = (await pool.query(`SELECT code FROM roles WHERE built_in AND code <> 'ADMIN'`)).rows.map((r) => r.code as string);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL app.audit_off = 'on'`);
    for (const role of roles)
      for (const m of MODULES as readonly ModuleDef[])
        await c.query('INSERT INTO role_access(role,module,can_view,can_edit) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
          [role, m.key, !!m.view?.includes(role) || !!m.edit?.includes(role) && !!m.view, !!m.edit?.includes(role)]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

/** Milk is counted in whole litres. Milk saved with ml (such as 55 L 55 ml) is cut back to its litres, at least 1 L,
 *  through the same correction an admin makes, so stock, vendor bills and indents follow. Does nothing once all are whole. */
async function wholeLitres() {
  const whole = (v: number) => Math.max(1, Math.trunc(v));
  const grns = (await pool.query(`SELECT l.receipt_id, json_agg(json_build_object('id', l.id, 'qty', l.qty)) ls FROM site_receipt_lines l JOIN items i ON i.id=l.item_id
     WHERE i.is_milk AND l.qty <> trunc(l.qty) GROUP BY 1 ORDER BY 1`)).rows;
  for (const g of grns)
    await tx((c) => rewriteSiteReceipt(c, g.receipt_id, { lines: g.ls.map((l: any) => ({ id: l.id, qty: whole(Number(l.qty)) })) }));
  const ind = (await pool.query(`SELECT DISTINCT l.indent_id FROM indent_lines l JOIN items i ON i.id=l.item_id
     WHERE i.is_milk AND (l.qty_requested <> trunc(l.qty_requested) OR l.qty_approved <> trunc(l.qty_approved))`)).rows;
  for (const { indent_id } of ind)
    await tx(async (c) => {
      await c.query(`UPDATE indent_lines l SET qty_requested = GREATEST(1, trunc(l.qty_requested)), qty_approved = CASE WHEN l.qty_approved > 0 THEN GREATEST(1, trunc(l.qty_approved)) ELSE l.qty_approved END
                     FROM items i WHERE i.id=l.item_id AND i.is_milk AND l.indent_id=$1`, [indent_id]);
      await refreshIndent(c, indent_id);
    });
  const rest = (await pool.query(`SELECT (SELECT COUNT(*) FROM local_purchase_lines l JOIN items i ON i.id=l.item_id WHERE i.is_milk AND l.qty <> trunc(l.qty))::int lp,
     (SELECT COUNT(*) FROM stock_ledger l JOIN items i ON i.id=l.item_id WHERE i.is_milk AND l.qty <> trunc(l.qty))::int ledger`)).rows[0];
  if (grns.length || ind.length) console.log(`Milk in whole litres: ${grns.length} site GRN(s) and ${ind.length} indent(s) corrected`);
  if (rest.lp || rest.ledger) console.log(`Milk still with ml: ${rest.lp} local purchase line(s), ${rest.ledger} stock entries (consumption, counts)`);
}

async function main() {
  const reset = process.argv.includes('--reset');
  const exists = (await pool.query(`SELECT to_regclass('public.users') t`)).rows[0].t;
  if (reset) {
    console.log('Dropping schema public …');
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  }
  if (!exists || reset) {
    await pool.query(fs.readFileSync(path.join(here, 'schema.sql'), 'utf8'));
    console.log('Schema created.');
  }
  const dir = path.join(here, 'migrations');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    await pool.query(fs.readFileSync(path.join(dir, file), 'utf8'));
    console.log(`Applied ${file}`);
  }
  await syncAccessDefaults();
  await wholeLitres();
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
