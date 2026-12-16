import { randomInt } from 'node:crypto';

/** One JSON object per line, so the host's log search can filter on any field */
type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Level[] = ['debug', 'info', 'warn', 'error'];
const MIN = Math.max(0, ORDER.indexOf((process.env.LOG_LEVEL ?? 'info') as Level));

export const VERSION = (process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.APP_VERSION ?? 'dev').slice(0, 7);
export const PRODUCTION = !!process.env.VERCEL || process.env.NODE_ENV === 'production';

export function log(level: Level, event: string, fields: Record<string, unknown> = {}) {
  if (ORDER.indexOf(level) < MIN) return;
  const line = JSON.stringify({ at: new Date().toISOString(), level, event, version: VERSION, ...fields });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

// no 0/O or 1/I, as people read these out over the phone
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const newRef = () => Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('');

const PRIVATE = /pass|token|secret|auth|current|^next$|salary|rent|bank|account|aadhaar|^pan$/i;
/** A copy fit for the log: secrets and pay details hidden, long text and lists shortened */
export function redact(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return v.length > 300 ? `${v.slice(0, 120)}… (${v.length} characters)` : v;
  if (v === null || typeof v !== 'object') return v;
  if (depth > 4) return '…';
  if (Array.isArray(v)) return [...v.slice(0, 30).map((x) => redact(x, depth + 1)), ...(v.length > 30 ? [`… ${v.length - 30} more`] : [])];
  return Object.fromEntries(Object.entries(v).slice(0, 60).map(([k, x]) => [k, PRIVATE.test(k) ? '(hidden)' : redact(x, depth + 1)]));
}
