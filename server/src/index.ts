import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { one, pool, q } from './lib/db.js';
import { authenticate, loadUser, signToken, viewGate } from './lib/auth.js';
import { bad, HttpError } from './lib/http.js';
import { errorHandler } from './lib/errors.js';
import { log, VERSION } from './lib/log.js';
import { requestLog, secureHeaders } from './lib/requests.js';
import masters from './routes/masters.js';
import inventory from './routes/inventory.js';
import operations from './routes/operations.js';
import finance from './routes/finance.js';
import people from './routes/people.js';
import analytics from './routes/analytics.js';
import masterData from './routes/masterData.js';
import admin from './routes/admin.js';
import hierarchy from './routes/hierarchy.js';
import milk from './routes/milk.js';
import problems, { clientError } from './routes/problems.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.VERCEL ? 1 : 'loopback'); // so req.ip is the visitor, not the host's proxy
app.use(requestLog, secureHeaders);
app.use(cors({ origin: process.env.CORS_ORIGIN?.split(',').map((s) => s.trim()) ?? true, exposedHeaders: ['X-Request-Id'], maxAge: 86400 }));
// answers hold business data: no shared or browser cache keeps them (photos set their own rule)
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use(express.json({ limit: '4mb' }));

app.get('/api/health', async (_req, res) => {
  const t = Date.now();
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, version: VERSION, db_ms: Date.now() - t });
  } catch (e: any) {
    log('error', 'health_failed', { message: e.message });
    res.status(503).json({ ok: false, version: VERSION });
  }
});

const MAX_FAILURES = 8;
const MAX_FAILURES_PER_PLACE = 60; // a whole office can share one address
// compared when the username is unknown, so a wrong username takes as long as a wrong password
const NOBODY = bcrypt.hashSync('nobody', 10);

// counted in the database so the limit holds when several server instances run (as on Vercel)
app.post('/api/auth/login', async (req, res) => {
  const login = String(req.body?.login ?? req.body?.email ?? '').toLowerCase().trim();
  const password = String(req.body?.password ?? '');
  if (!login || !password) throw bad('Username and password are required');
  const place = `ip ${req.ip}`;
  const blocked = await one(
    `SELECT 1 FROM login_attempts WHERE first_at > now() - INTERVAL '10 minutes' AND ((key=$1 AND failures >= $3) OR (key=$2 AND failures >= $4))`,
    [login, place, MAX_FAILURES, MAX_FAILURES_PER_PLACE]);
  if (blocked) throw new HttpError(429, 'Too many attempts, try again in 10 minutes');
  const u = await one<any>('SELECT id, password_hash FROM users WHERE lower(email)=$1 OR lower(username)=$1 LIMIT 1', [login]);
  const matches = await bcrypt.compare(password, u?.password_hash ?? NOBODY);
  const user = u && matches ? await loadUser(u.id) : undefined;
  if (!user) {
    await q(`INSERT INTO login_attempts(key, failures, first_at) SELECT k, 1, now() FROM unnest($1::text[]) k
             ON CONFLICT (key) DO UPDATE SET
               failures = CASE WHEN login_attempts.first_at > now() - INTERVAL '10 minutes' THEN login_attempts.failures + 1 ELSE 1 END,
               first_at = CASE WHEN login_attempts.first_at > now() - INTERVAL '10 minutes' THEN login_attempts.first_at ELSE now() END`, [[login, place]]);
    log('warn', 'sign_in_failed', { ref: req.ref, user: u?.id ?? null, ip: req.ip, reason: !u ? 'unknown username' : !matches ? 'wrong password' : 'account disabled' });
    throw new HttpError(401, 'Invalid username or password');
  }
  await q('DELETE FROM login_attempts WHERE key=$1', [login]);
  log('info', 'signed_in', { ref: req.ref, user: user.id, role: user.role });
  res.json({ token: signToken(user.id, user.session_version), user });
});

app.post('/api/client-errors', clientError);

app.use('/api', authenticate);
app.get('/api/auth/me', (req, res) => res.json(req.user));
app.post('/api/auth/change-password', async (req, res) => {
  const { current, next } = req.body ?? {};
  const u = await one<any>('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
  if (!(await bcrypt.compare(String(current ?? ''), u.password_hash))) throw bad('Current password is incorrect');
  if (String(next ?? '').length < 8) throw bad('New password must be at least 8 characters');
  if (String(next) === String(current)) throw bad('Choose a password different from the current one');
  // a new session version ends every other session; this one gets a fresh token under it
  const row = await one<{ session_version: number }>(
    'UPDATE users SET password_hash=$2, must_change_password=FALSE, session_version=session_version+1 WHERE id=$1 RETURNING session_version',
    [req.user.id, await bcrypt.hash(String(next), 10)]);
  res.json({ token: signToken(req.user.id, row!.session_version), user: await loadUser(req.user.id) });
});

app.use('/api', viewGate);
app.use('/api/master-data', masterData);
app.use('/api', admin);
app.use('/api', hierarchy);
app.use('/api', problems);
app.use('/api', masters);
app.use('/api', inventory);
app.use('/api', milk);
app.use('/api', operations);
app.use('/api/finance', finance);
app.use('/api', people);
app.use('/api', analytics);
app.use('/api', (_req, _res, next) => next(new HttpError(404, 'API route not found')));

// Serve the built client in production
const here = path.dirname(fileURLToPath(import.meta.url));
const clientDist = [path.resolve(here, '../../client/dist'), path.resolve(here, '../../../client/dist')].find((p) => fs.existsSync(p));
if (clientDist) {
  app.use(express.static(clientDist));
  app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
}

app.use(errorHandler);

process.on('unhandledRejection', (e: any) => log('error', 'unhandled_rejection', { message: e?.message ?? String(e), stack: e?.stack }));
process.on('uncaughtException', (e) => { // the process can no longer be trusted; the host starts a new one
  log('error', 'uncaught_exception', { message: e.message, stack: e.stack });
  process.exit(1);
});

// Vercel runs the exported app itself; everywhere else this process listens
if (!process.env.VERCEL) {
  const port = Number(process.env.PORT ?? 4000);
  const server = app.listen(port, () => log('info', 'started', { url: `http://localhost:${port}` }));
  // let requests in progress finish before stopping
  for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.once(signal, () => {
      log('info', 'stopping', { signal });
      setTimeout(() => process.exit(0), 10_000).unref();
      server.close(() => pool.end().finally(() => process.exit(0)));
    });
}

export default app;
