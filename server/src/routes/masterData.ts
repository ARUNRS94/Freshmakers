import { Router, type Request } from 'express';
import type { PoolClient } from 'pg';
import { one, pool, q, tx, type Db } from '../lib/db.js';
import { bad, forbidden, notFound, today } from '../lib/http.js';
import { parseCsv } from '../lib/csv.js';
import { audit } from '../lib/stock.js';
import { hasAccess } from '../lib/auth.js';
import { describeField, exampleRows, guardFormula, MASTERS, parseCell, type MasterDef, type Ref } from '../lib/masterData.js';

const r = Router();

const canView = (req: Request, d: MasterDef) => hasAccess(req.user, d.module, 'view');
const canEdit = (req: Request, d: MasterDef) => hasAccess(req.user, d.module, 'edit');

function master(req: Request) {
  const def = MASTERS.find((m) => m.key === req.params.key);
  if (!def) throw notFound('Master');
  if (!canView(req, def)) throw forbidden();
  return def;
}

/** Ops heads and other scoped users only reach their own sites */
const siteScope = (req: Request, def: MasterDef) => (def.siteColumn ? req.user.siteIds : null);
const pkOf = (def: MasterDef) => def.pk ?? ['id'];

const columnsOf = (def: MasterDef) => def.fields.map((f) => ({ key: f.column, label: f.label }));

r.get('/', async (req, res) => {
  const visible = MASTERS.filter((d) => canView(req, d));
  const counts = await Promise.all(visible.map((d) => {
    const scope = siteScope(req, d);
    return scope === null
      ? one<{ n: number }>(`SELECT COUNT(*)::int n FROM ${d.table}`)
      : one<{ n: number }>(`SELECT COUNT(*)::int n FROM ${d.table} WHERE ${d.siteColumn} = ANY($1)`, [scope]);
  }));
  res.json(visible.map((d, i) => ({
    key: d.key, label: d.label, note: d.note, manage: d.manage, needs: d.needs, count: counts[i]!.n, can_import: canEdit(req, d),
    match_on: d.fields.filter((f) => f.key).map((f) => f.label),
  })));
});

r.get('/:key/template', (req, res) => {
  const def = master(req);
  const row = (cell: (f: MasterDef['fields'][number]) => string, prefix: string) =>
    Object.fromEntries(def.fields.map((f, i) => [f.column, (i === 0 ? prefix : '') + cell(f)]));
  res.json({ columns: columnsOf(def), rows: [row(describeField, '# '), ...exampleRows(def).map((cell) => row(cell, '#'))] });
});

async function loadRefs(def: MasterDef, db: Db = pool) {
  const refs = new Map<Ref, { byValue: Map<string, number>; byId: Map<number, string> }>();
  for (const { ref } of def.fields) {
    if (!ref || refs.has(ref)) continue;
    const rows = await q<any>(`SELECT * FROM ${ref.table}`, [], db);
    const byValue = new Map<string, number>();
    // reversed so the first listed column wins a clash
    for (const col of [...ref.match].reverse())
      for (const row of rows) if (row[col] != null) byValue.set(String(row[col]).toLowerCase(), row[ref.value ?? 'id']);
    refs.set(ref, { byValue, byId: new Map(rows.map((row) => [row[ref.value ?? 'id'], row[ref.show]])) });
  }
  return refs;
}

/** For each record, the ids it is linked to through a list field */
async function loadLinks(def: MasterDef, db: Db = pool) {
  const links = new Map<string, Map<number, number[]>>();
  for (const { column, list } of def.fields) {
    if (!list) continue;
    const rows = await q<{ own: number; ids: number[] }>(`SELECT ${list.own} own, array_agg(${list.other} ORDER BY ${list.other}) ids FROM ${list.table} GROUP BY 1`, [], db);
    links.set(column, new Map(rows.map((x) => [x.own, x.ids])));
  }
  return links;
}

r.get('/:key/export', async (req, res) => {
  const def = master(req);
  const scope = siteScope(req, def);
  const [refs, links, rows] = await Promise.all([
    loadRefs(def),
    loadLinks(def),
    scope === null ? q<any>(`SELECT * FROM ${def.table} ORDER BY ${pkOf(def).join(',')}`) : q<any>(`SELECT * FROM ${def.table} WHERE ${def.siteColumn} = ANY($1) ORDER BY ${pkOf(def).join(',')}`, [scope]),
  ]);
  res.json({
    columns: columnsOf(def),
    rows: rows.map((row) => Object.fromEntries(def.fields.map((f) => {
      if (f.list) return [f.column, (links.get(f.column)!.get(row.id) ?? []).map((id) => refs.get(f.ref!)!.byId.get(id)).join('; ')];
      const v = row[f.column];
      if (v === null || v === undefined) return [f.column, ''];
      if (f.ref) return [f.column, refs.get(f.ref)!.byId.get(v) ?? ''];
      if (f.type === 'bool') return [f.column, v ? 'Yes' : 'No'];
      return [f.column, typeof v === 'string' ? guardFormula(v) : v];
    }))),
  });
});

const normalise = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const ROLLBACK = new Error('rollback');
const MAX_ERRORS_RETURNED = 200;

interface RowError { row: number; column: string; message: string }

/** Validates by really writing inside a transaction, so database rules are checked too; a dry run then rolls back. */
async function runImport(def: MasterDef, csv: string, dryRun: boolean, req: Request) {
  const [header, ...rows] = parseCsv(csv);
  if (!header) throw bad('The file is empty');
  if (!rows.length) throw bad('The file has no data rows. Rows starting with # are ignored.');

  const labels = header.cells.map(normalise);
  const repeated = def.fields.find((f) => labels.filter((l) => l === normalise(f.label)).length > 1);
  if (repeated) throw bad(`The column "${repeated.label}" appears more than once`);
  const mapped = def.fields.map((f) => ({ f, idx: labels.indexOf(normalise(f.label)) }));
  const missing = mapped.filter(({ f, idx }) => idx < 0 && f.key && !f.todayIfBlank).map(({ f }) => f.label);
  if (missing.length) throw bad(`Missing column: ${missing.join(', ')}. Download the template to see the expected headings.`);
  const known = new Set(def.fields.map((f) => normalise(f.label)));
  const warnings = header.cells.filter((c, i) => c.trim() && !known.has(labels[i])).map((c) => `Ignored unknown column "${c.trim()}"`);

  const keyFields = def.fields.filter((f) => f.key);
  const keyOf = (v: Record<string, unknown>) => keyFields.map((f) => String(v[f.column]).toLowerCase()).join('\u0000');
  const scope = siteScope(req, def);

  const errors: RowError[] = [];
  let created = 0, updated = 0, unchanged = 0;

  const importRows = async (c: PoolClient) => {
    const refs = await loadRefs(def, c);
    const links = await loadLinks(def, c);
    const existing = new Map((await q<any>(`SELECT * FROM ${def.table}`, [], c)).map((row) => [keyOf(row), row]));
    const seen = new Map<string, number>();

    for (const { line, cells } of rows) {
      const values: Record<string, unknown> = {};
      const lists: { f: MasterDef['fields'][number]; ids: number[] }[] = [];
      const rowErrors: RowError[] = [];
      const fail = (column: string, message: string) => rowErrors.push({ row: line, column, message });
      const invalid = new Set<string>();

      for (const { f, idx } of mapped) {
        const raw = idx < 0 ? '' : (cells[idx] ?? '').trim();
        if (!raw) {
          if (f.todayIfBlank) values[f.column] = today();
          continue;
        }
        if (f.list) {
          const codes = /^any$/i.test(raw) ? [] : raw.split(/[;,|\n]/).map((s) => s.trim()).filter(Boolean);
          const ids = codes.map((s) => refs.get(f.ref!)!.byValue.get(s.toLowerCase()));
          codes.forEach((s, i) => { if (ids[i] === undefined) fail(f.label, `No ${f.ref!.noun} matches "${s}"`); });
          lists.push({ f, ids: [...new Set(ids as number[])] });
          continue;
        }
        if (f.ref) {
          const id = refs.get(f.ref)!.byValue.get(raw.toLowerCase());
          if (id === undefined) { invalid.add(f.column); fail(f.label, `No ${f.ref.noun} matches "${raw}"`); } else values[f.column] = id;
          continue;
        }
        const parsed = parseCell(f, raw);
        if ('error' in parsed) { invalid.add(f.column); fail(f.label, parsed.error); } else values[f.column] = parsed.value;
      }

      const keyComplete = keyFields.every((f) => values[f.column] !== undefined);
      for (const f of keyFields) if (values[f.column] === undefined && !invalid.has(f.column)) fail(f.label, 'is required');

      const key = keyComplete ? keyOf(values) : null;
      const found = key === null ? undefined : existing.get(key);
      if (key !== null) {
        const first = seen.get(key);
        if (first) fail(keyFields.map((f) => f.label).join(' + '), `Same record as row ${first}`);
        else seen.set(key, line);
      }
      if (keyComplete && !found && def.noCreate) fail(keyFields[0].label, `No employee has this code. ${def.noCreate}`);
      else if (keyComplete && !found)
        for (const f of def.fields) if (f.required && values[f.column] === undefined && !invalid.has(f.column)) fail(f.label, 'is required for a new record');
      if (scope !== null) {
        const col = def.siteColumn!;
        if (found && !scope.includes(found[col])) fail(keyFields[0].label, 'This site is outside your area');
        else if (col !== 'id' && values[col] !== undefined && !scope.includes(values[col] as number)) fail('Site Code', 'This site is outside your area');
        if (def.key === 'sites' && values.region_id !== undefined && values.region_id !== req.user.region_id) fail('Region', 'You can only use your own region');
      }
      if (!rowErrors.length && def.check) {
        const problem = await def.check(values, found, c);
        if (problem) fail('', problem);
      }
      if (rowErrors.length) { errors.push(...rowErrors); continue; }

      const columns = Object.keys(values).filter((col) => !found
        || (!keyFields.some((f) => f.column === col) && String(found[col] ?? '') !== String(values[col])));
      const changedLists = lists.filter(({ f, ids }) => {
        const now = (found && links.get(f.column)!.get(found.id)) ?? [];
        return now.length !== ids.length || ids.some((id) => !now.includes(id));
      });
      if (found && !columns.length && !changedLists.length) { unchanged++; continue; }

      const params = columns.map((col) => values[col]);
      await c.query('SAVEPOINT import_row');
      try {
        const pk = pkOf(def);
        let saved = found;
        if (found && columns.length) await c.query(`UPDATE ${def.table} SET ${columns.map((col, i) => `${col}=$${i + 1}`).join(',')} WHERE ${pk.map((k, i) => `${k}=$${columns.length + i + 1}`).join(' AND ')}`, [...params, ...pk.map((k) => found[k])]);
        if (!found) saved = (await c.query(`INSERT INTO ${def.table}(${columns.join(',')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, params)).rows[0];
        for (const { f, ids } of changedLists) {
          const { table, own, other } = f.list!;
          await c.query(`DELETE FROM ${table} WHERE ${own}=$1 AND NOT (${other} = ANY($2))`, [saved!.id, ids]);
          await c.query(`INSERT INTO ${table}(${own}, ${other}) SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING`, [saved!.id, ids]);
        }
        // later rows may refer to this one, e.g. an employee who reports to someone added above
        if (!found) for (const [ref, known] of refs) if (ref.table === def.table) for (const col of ref.match) if (saved![col] != null) known.byValue.set(String(saved![col]).toLowerCase(), saved![ref.value ?? 'id']);
        await c.query('RELEASE SAVEPOINT import_row');
        if (found) updated++; else created++;
      } catch (e: any) {
        if (!/^(22|23)/.test(e?.code ?? '')) throw e;
        await c.query('ROLLBACK TO SAVEPOINT import_row');
        errors.push({ row: line, column: '', message: e.code === '23505' ? `Duplicate value: ${e.detail ?? ''}` : e.message });
      }
    }
    if (dryRun || errors.length) throw ROLLBACK;
    await audit(c, req.user.id, 'IMPORT', def.table, undefined, { created, updated, unchanged });
  };

  try {
    await tx(importRows);
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
  return {
    total: rows.length, created, updated, unchanged, warnings,
    error_count: errors.length, errors: errors.slice(0, MAX_ERRORS_RETURNED),
    applied: !dryRun && errors.length === 0,
  };
}

r.post('/:key/import', async (req, res) => {
  const def = master(req);
  if (!canEdit(req, def)) throw forbidden();
  if (typeof req.body?.csv !== 'string') throw bad('csv is required');
  res.json(await runImport(def, req.body.csv, req.body.dry_run !== false, req));
});

export default r;
