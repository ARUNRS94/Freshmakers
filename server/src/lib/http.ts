import type { Request, Response, NextFunction } from 'express';

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}
export const bad = (msg: string, details?: unknown) => new HttpError(400, msg, details);
export const notFound = (what = 'Record') => new HttpError(404, `${what} not found`);
export const forbidden = (msg = 'You do not have permission for this action') => new HttpError(403, msg);

/** Plain messages for the unique rules people actually hit */
const DUPLICATE: Record<string, string> = {
  items_name_unique: 'An item with this name already exists',
  items_code_key: 'An item with this code already exists',
  goods_types_code_key: 'A goods type with this code already exists',
  goods_types_name_key: 'A goods type with this name already exists',
  units_code_key: 'A unit with this code already exists',
  item_categories_name_key: 'A category with this name already exists',
  payment_terms_name_key: 'A payment term with this name already exists',
  clients_code_key: 'A customer with this code already exists',
  sites_code_key: 'A site with this code already exists',
  vendors_code_key: 'A vendor with this code already exists',
  employees_code_key: 'An employee with this code already exists',
};

export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, details: err.details });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON body' });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'The file is too large' });
  // Postgres errors
  if (err?.code === '23505') return res.status(409).json({ error: DUPLICATE[err.constraint] ?? 'Duplicate value: ' + (err.detail ?? '') });
  if (err?.code === '23503') return res.status(409).json({ error: 'Linked record missing or record is in use: ' + (err.detail ?? '') });
  if (['23514', '22P02', '23502', '22007', '22008'].includes(err?.code))
    return res.status(400).json({ error: 'Invalid data: ' + (err.message ?? '') });
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
}

/** Parse helpers for query/body values */
export const num = (v: unknown): number | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  if (Number.isNaN(n)) throw bad(`Invalid number: ${v}`);
  return n;
};
export const str = (v: unknown): string | undefined =>
  v === undefined || v === null || v === '' ? undefined : String(v).trim();
export const date = (v: unknown): string | undefined => {
  const s = str(v);
  if (s === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw bad(`Invalid date: ${s} (use YYYY-MM-DD)`);
  return s;
};
export function must<T>(v: T | undefined | null, name: string): T {
  if (v === undefined || v === null || (v as any) === '') throw bad(`${name} is required`);
  return v;
}
const indiaDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
/** Today in India, wherever the server runs: at 5 am, when milk arrives, a UTC server is still on yesterday */
export const today = () => indiaDay.format(new Date());
export const addDays = (d: string, n: number) => {
  const x = new Date(d + 'T00:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

export function lines<T = any>(v: unknown, name = 'lines'): T[] {
  if (!Array.isArray(v) || v.length === 0) throw bad(`At least one ${name.replace(/s$/, '')} is required`);
  return v as T[];
}
