import { createHash } from 'node:crypto';
import { pool } from './db.js';
import { log, redact, VERSION } from './log.js';

export interface Problem {
  source: 'SERVER' | 'APP' | 'REPORT';
  message: string;
  stack?: string | null;
  method?: string | null;
  path?: string | null;
  status?: number | null;
  code?: string | null;
  user_id?: number | null;
  version?: string | null;
  user_agent?: string | null;
  details?: unknown;
  ref: string;
}

const cut = (s: unknown, n: number) => (s === undefined || s === null ? null : String(s).replace(/\0/g, '').slice(0, n));
const sameish = (s: string) => s.replace(/\d+/g, '#');
const KEEP_DAYS = 120;
function json(details: unknown) {
  if (details === undefined) return null;
  const s = JSON.stringify(redact(details)).replace(/\\u0000/g, '');
  return s.length > 60_000 ? JSON.stringify({ note: 'Too large to keep', size: s.length }) : s;
}

/**
 * Keeps a problem where an admin can find it. Never throws, and gives up after 3 seconds, so logging cannot
 * make a bad moment worse. The same error again for the same person within a day is counted, not repeated.
 */
export async function recordProblem(p: Problem): Promise<void> {
  const fingerprint = createHash('sha1').update([p.source, p.method, sameish(p.path ?? ''), sameish(p.message)].join('|')).digest('hex').slice(0, 20);
  const work = (async () => {
    if (p.source !== 'REPORT') {
      const again = await pool.query(
        `UPDATE problem_log SET times = times + 1, last_at = now(), refs = (refs || $3::text)[GREATEST(1, cardinality(refs) - 18):]
         WHERE id = (SELECT id FROM problem_log WHERE fingerprint=$1 AND user_id IS NOT DISTINCT FROM $2 AND resolved_at IS NULL
                     AND last_at > now() - INTERVAL '1 day' ORDER BY id DESC LIMIT 1)`, [fingerprint, p.user_id ?? null, p.ref]);
      if (again.rowCount) return;
    }
    await pool.query(
      `INSERT INTO problem_log(source,message,stack,method,path,status,code,user_id,version,user_agent,details,refs,fingerprint)
       VALUES ($1,$2,$3,$4,$5,$6,$7,(SELECT id FROM users WHERE id=$8),$9,$10,$11,ARRAY[$12::text],$13)`,
      [p.source, cut(p.message, 2000), cut(p.stack, 8000), p.method ?? null, cut(p.path, 500), p.status ?? null, cut(p.code, 40), p.user_id ?? null,
        cut(p.version ?? VERSION, 40), cut(p.user_agent, 400), json(p.details), p.ref, fingerprint]);
    if (Math.random() < 0.02) await pool.query(`DELETE FROM problem_log WHERE last_at < now() - make_interval(days => $1)`, [KEEP_DAYS]);
  })();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('timed out')), 3000); });
  work.catch(() => {}); // if it fails after the time limit, nobody is listening any more
  try {
    await Promise.race([work, late]);
  } catch (e: any) {
    log('error', 'problem_not_saved', { ref: p.ref, reason: e.message });
  } finally {
    clearTimeout(timer);
  }
}
