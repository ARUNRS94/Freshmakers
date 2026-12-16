import { Router, type Request, type Response } from 'express';
import { one, q, Where } from '../lib/db.js';
import { need, tokenUserId } from '../lib/auth.js';
import { addDays, bad, date, must, notFound, num, str, today } from '../lib/http.js';
import { log } from '../lib/log.js';
import { recordProblem } from '../lib/problems.js';

const r = Router();
const LIMIT = 500;

/** Errors caught by the app itself. Open to signed-out visitors too, since the sign-in page can fail, so the volume is limited. */
export async function clientError(req: Request, res: Response) {
  const b = req.body ?? {};
  const message = str(b.message);
  if (!message) throw bad('message is required');
  const userId = tokenUserId(req);
  const recent = await one<{ n: number }>(`SELECT COUNT(*)::int n FROM problem_log WHERE source='APP' AND first_at > now() - INTERVAL '1 hour' AND user_id IS NOT DISTINCT FROM $1`, [userId]);
  log('warn', 'app_error', { ref: req.ref, user: userId, message: message.slice(0, 300), path: str(b.path), app_version: str(b.version) });
  if (recent!.n < 40)
    await recordProblem({ source: 'APP', message, stack: str(b.stack), path: str(b.path), code: str(b.kind), user_id: userId, version: str(b.version),
      user_agent: req.get('user-agent'), details: { steps: b.steps, device: b.device }, ref: req.ref });
  res.status(202).json({ ref: req.ref });
}

/** "Report a problem" from anyone signed in */
r.post('/problems', async (req, res) => {
  const message = must(str(req.body?.message), 'What went wrong');
  if (message.length < 5) throw bad('Please describe what went wrong');
  const recent = await one<{ n: number }>(`SELECT COUNT(*)::int n FROM problem_log WHERE source='REPORT' AND user_id=$1 AND first_at > now() - INTERVAL '1 hour'`, [req.user.id]);
  if (recent!.n >= 20) throw bad('You have sent many reports in the last hour. Please try again later.');
  const b = req.body;
  log('info', 'problem_reported', { ref: req.ref, user: req.user.id, path: str(b.path) });
  await recordProblem({ source: 'REPORT', message, path: str(b.path), user_id: req.user.id, version: str(b.version), user_agent: req.get('user-agent'),
    details: { steps: b.steps, device: b.device }, ref: req.ref });
  if (!(await one('SELECT 1 FROM problem_log WHERE $1 = ANY(refs)', [req.ref]))) throw new Error('The problem report could not be saved');
  res.status(201).json({ ref: req.ref });
});

r.get('/problems', async (req, res) => {
  const w = new Where();
  const term = str(req.query.q);
  if (term) {
    // a reference finds its problem whatever the other filters say
    const like = w.p(`%${term}%`), ref = w.p(term.toUpperCase());
    w.parts.push(`(p.message ILIKE ${like} OR p.path ILIKE ${like} OR u.name ILIKE ${like} OR ${ref} = ANY(p.refs))`);
  } else {
    const to = date(req.query.to) ?? today();
    w.add('p.last_at >= ?::date', date(req.query.from) ?? addDays(to, -29));
    w.add('p.last_at < ?::date', addDays(to, 1));
    if (req.query.source) w.add('p.source = ?', String(req.query.source));
    if (req.query.state !== 'ALL') w.parts.push(req.query.state === 'RESOLVED' ? 'p.resolved_at IS NOT NULL' : 'p.resolved_at IS NULL');
  }
  res.json(await q(
    `SELECT p.id, p.source, p.message, p.method, p.path, p.status, p.times, p.first_at, p.last_at, p.resolved_at, p.refs[cardinality(p.refs)] ref, u.name user_name, ro.name role_name
     FROM problem_log p LEFT JOIN users u ON u.id=p.user_id LEFT JOIN roles ro ON ro.code=u.role ${w.sql} ORDER BY p.last_at DESC LIMIT ${LIMIT}`, w.params));
});

r.get('/problems/:id', async (req, res) => {
  const p = await one(
    `SELECT p.*, u.name user_name, ro.name role_name, ru.name resolved_by_name FROM problem_log p LEFT JOIN users u ON u.id=p.user_id
     LEFT JOIN roles ro ON ro.code=u.role LEFT JOIN users ru ON ru.id=p.resolved_by WHERE p.id=$1`, [must(num(req.params.id), 'id')]);
  if (!p) throw notFound('Problem');
  res.json(p);
});

r.put('/problems/:id', need('problems'), async (req, res) => {
  const done = !!req.body?.resolved;
  const row = await one(
    `UPDATE problem_log SET resolved_at=CASE WHEN $2 THEN COALESCE(resolved_at, now()) END, resolved_by=CASE WHEN $2 THEN $3::int END, note=$4 WHERE id=$1 RETURNING id`,
    [must(num(req.params.id), 'id'), done, req.user.id, str(req.body?.note) ?? null]);
  if (!row) throw notFound('Problem');
  res.json({ ok: true });
});

export default r;
