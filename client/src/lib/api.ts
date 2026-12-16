import { step } from './log';

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '/api';
const TOKEN_KEY = 'fm_token';

export class ApiError extends Error {
  status: number;
  /** reference to quote when reporting the problem */
  ref?: string;
  details?: { warnings?: string[]; needs_override?: boolean; [k: string]: unknown };
  constructor(status: number, message: string, details?: ApiError['details']) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const tokenStore = {
  get: () => {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set: (t: string | null) => {
    try {
      if (t) localStorage.setItem(TOKEN_KEY, t);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* storage unavailable */
    }
  },
};

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = tokenStore.get();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET');
  const began = Date.now();
  const where = path.split('?')[0]; // filters and searches stay out of the step list
  let res: Response;
  try {
    res = await fetch(`${BASE}${path.startsWith('/') ? path : '/' + path}`, {
      method,
      signal: AbortSignal.timeout?.(60_000),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e: any) {
    const late = e?.name === 'TimeoutError';
    step('api', `${method} ${where} ${late ? 'timed out' : 'no connection'} after ${Date.now() - began} ms`);
    if (late) throw new ApiError(0, method === 'GET' ? 'The server took too long to answer. Please try again.' : 'The server took too long to answer. Check whether it was saved before trying again.');
    throw new ApiError(0, 'Cannot reach the server. Check your connection.');
  }
  const text = await res.text().catch(() => {
    step('api', `${method} ${where} cut off`);
    throw new ApiError(0, 'The connection was cut off. Check whether it was saved before trying again.');
  });
  const ref = res.headers.get('X-Request-Id') ?? undefined;
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    step('api', `${method} ${where} ${res.status} answered with something other than JSON`);
    // a hosting error page or the app's own HTML, so the request never reached the API
    throw new ApiError(res.status, `Cannot reach the API (${res.status}). Check that it is deployed and that VITE_API_URL is set.`);
  }
  step('api', `${method} ${where} ${res.status} in ${Date.now() - began} ms${res.ok ? '' : ` · ${data?.error ?? ''}`}${!res.ok && ref ? ` · ref ${ref}` : ''}`);
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login') window.dispatchEvent(new Event('fm:logout'));
    const err = new ApiError(res.status, data?.error ?? `Request failed (${res.status})`, data?.details);
    err.ref = ref;
    throw err;
  }
  return data as T;
}

/** A file from the API, such as a GRN photo */
export async function apiBlob(path: string): Promise<Blob> {
  const token = tokenStore.get();
  const res = await fetch(`${BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }).catch(() => null);
  if (!res) throw new ApiError(0, 'Cannot reach the server. Check your connection.');
  if (!res.ok) throw new ApiError(res.status, 'The photo could not be loaded');
  return res.blob();
}

/** Build a query string, dropping empty values */
export function qs(params: Record<string, unknown>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}
