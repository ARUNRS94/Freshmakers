export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}
export const bad = (msg: string, details?: unknown) => new HttpError(400, msg, details);
export const notFound = (what = 'Record') => new HttpError(404, `${what} not found`);
export const forbidden = (msg = 'You do not have permission for this action') => new HttpError(403, msg);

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
const indiaTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** The time in India now, as HH:MM */
export const nowTime = () => indiaTime.format(new Date());
/** When goods arrived. Left out, it is now for a receipt dated today and unknown for an earlier one. */
export function arrivalTime(v: unknown, day: string): string | null {
  const s = str(v);
  if (!s) return day === today() ? nowTime() : null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw bad('Enter the GRN time as HH:MM');
  const soon = indiaTime.format(new Date(Date.now() + 5 * 60_000)); // phone clocks can run a little fast
  if (day === today() && s > soon && soon > '00:05') throw bad('The GRN time cannot be in the future');
  return s;
}
export const addDays = (d: string, n: number) => {
  const x = new Date(d + 'T00:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

export function lines<T = any>(v: unknown, name = 'lines'): T[] {
  if (!Array.isArray(v) || v.length === 0) throw bad(`At least one ${name.replace(/s$/, '')} is required`);
  return v as T[];
}
