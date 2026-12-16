import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';
import 'dotenv/config';
import { today } from './http.js';
import { log, PRODUCTION } from './log.js';

if (PRODUCTION && !process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set. Add it to the server environment variables.');

// Return NUMERIC/BIGINT as JS numbers and DATE as plain 'YYYY-MM-DD' strings
pg.types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/freshmakers',
  // each serverless instance has its own pool, so keep them small; above 1 because some queries run beside an open transaction
  max: process.env.VERCEL ? 5 : 20,
  // fail with a clear message instead of leaving someone's phone spinning
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  keepAlive: true,
  query_timeout: PRODUCTION ? 45_000 : undefined,
});
// the database may close an idle connection at any time; without this listener that would stop the whole server
pool.on('error', (e) => log('warn', 'db_idle_connection_lost', { message: e.message }));

export type Db = pg.Pool | pg.PoolClient;

/** The signed-in user for the current request; database triggers read it to attribute audit entries */
export const actor = new AsyncLocalStorage<{ userId: number }>();

export async function q<T = any>(sql: string, params: unknown[] = [], db: Db = pool): Promise<T[]> {
  // the user id is set per transaction, so a lone write needs a transaction of its own
  if (db === pool && actor.getStore() && !/^\s*select\b/i.test(sql)) return tx((c) => q<T>(sql, params, c));
  const r = await db.query(sql, params as any[]);
  return r.rows as T[];
}

export async function one<T = any>(sql: string, params: unknown[] = [], db: Db = pool): Promise<T | undefined> {
  const rows = await q<T>(sql, params, db);
  return rows[0];
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  let broken: Error | undefined;
  try {
    await c.query('BEGIN');
    const who = actor.getStore();
    if (who) await c.query(`SELECT set_config('app.user_id', $1, TRUE)`, [String(who.userId)]);
    const res = await fn(c);
    await c.query('COMMIT');
    return res;
  } catch (e) {
    // if even this fails the connection is gone: drop it, and report the original error
    await c.query('ROLLBACK').catch((x) => { broken = x; });
    throw e;
  } finally {
    c.release(broken);
  }
}

/** Tiny WHERE builder: w.add('s.region_id = ?', 5) — '?' placeholders become $n */
export class Where {
  params: unknown[] = [];
  parts: string[] = [];
  add(cond: string, ...vals: unknown[]) {
    let i = 0;
    const sql = cond.replace(/\?/g, () => {
      this.params.push(vals[i++]);
      return `$${this.params.length}`;
    });
    this.parts.push(sql);
    return this;
  }
  /** add a param and return its placeholder */
  p(val: unknown) {
    this.params.push(val);
    return `$${this.params.length}`;
  }
  get sql() {
    return this.parts.length ? 'WHERE ' + this.parts.join(' AND ') : '';
  }
  get and() {
    return this.parts.length ? ' AND ' + this.parts.join(' AND ') : '';
  }
}

/** Generate document numbers like IND-2611-00042 */
export async function nextDocNo(prefix: string, db: Db): Promise<string> {
  const ym = today().slice(2, 7).replace('-', ''); // the month in India
  const key = `${prefix}-${ym}`;
  const r = await one<{ last_no: number }>(
    `INSERT INTO doc_sequences(prefix,last_no) VALUES ($1,1)
     ON CONFLICT (prefix) DO UPDATE SET last_no = doc_sequences.last_no + 1 RETURNING last_no`,
    [key],
    db,
  );
  return `${key}-${String(r!.last_no).padStart(5, '0')}`;
}

export async function setting<T = any>(key: string, fallback: T): Promise<T> {
  const r = await one<{ value: T }>('SELECT value FROM app_settings WHERE key=$1', [key]);
  return r ? r.value : fallback;
}
