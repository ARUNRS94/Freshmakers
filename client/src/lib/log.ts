declare const __APP_VERSION__: string;
export const APP_VERSION = __APP_VERSION__;

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '/api';
const MAX_STEPS = 30;
const MAX_PER_VISIT = 15;

/** What the person did just before a problem: pages, buttons and server answers. Kept in memory only; never what was typed. */
const steps: string[] = [];
export function step(kind: 'page' | 'click' | 'api' | 'error', text: string) {
  steps.push(`${new Date().toLocaleTimeString('en-GB')} ${kind}: ${text.slice(0, 250)}`);
  if (steps.length > MAX_STEPS) steps.shift();
}

/** Sent with every problem */
export const context = () => ({
  version: APP_VERSION,
  path: location.pathname + location.search,
  steps: [...steps],
  device: {
    screen: `${innerWidth}x${innerHeight} @${devicePixelRatio}`,
    installed: matchMedia('(display-mode: standalone)').matches,
    touch: matchMedia('(pointer: coarse)').matches,
    online: navigator.onLine,
    time: new Date().toString(),
  },
});

const sent = new Set<string>();

/** Records an error on the server; returns its reference. Never throws. */
export async function reportError(kind: string, error: unknown, extra?: string): Promise<string | undefined> {
  const e = error as { message?: string; stack?: string } | undefined;
  const message = String(e?.message ?? error ?? 'Unknown error');
  step('error', message);
  const key = `${kind}|${message}`;
  if (sent.has(key) || sent.size >= MAX_PER_VISIT) return undefined;
  sent.add(key);
  try {
    let token: string | null = null;
    try { token = localStorage.getItem('fm_token'); } catch { /* storage unavailable */ }
    const res = await fetch(`${BASE}/client-errors`, {
      method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ kind, message, stack: [e?.stack, extra].filter(Boolean).join('\n\nScreen:').slice(0, 8000), ...context() }),
    });
    return res.ok ? (await res.json()).ref : undefined;
  } catch {
    return undefined;
  }
}

// not faults of this app: a layout notice browsers raise, and scripts that extensions add to the page
const IGNORE = /ResizeObserver loop|^Script error\.?$|(chrome|moz|safari-web)-extension:/;

/** Starts recording steps and catching errors nothing else handled */
export function watchErrors() {
  window.addEventListener('error', (e) => {
    if (!IGNORE.test(`${e.message} ${e.filename}`)) reportError('error', e.error ?? e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    // refusals and lost connections are answers, not bugs; the server already records its own failures
    if (r?.name === 'ApiError' || typeof r?.status === 'number' || r?.name === 'AbortError' || IGNORE.test(String(r?.stack ?? r))) return;
    reportError('promise', r);
  });
  document.addEventListener('click', (e) => {
    const el = (e.target as Element | null)?.closest?.('button, a, [role=tab]');
    if (el) step('click', (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 50));
  }, true);
  // after an update, a tab left open asks for files that are gone: load the new version, once
  window.addEventListener('vite:preloadError', (e) => {
    try {
      const last = Number(sessionStorage.getItem('fm_reload') ?? 0);
      if (Date.now() - last < 60_000) return; // reloading did not help, so let the error show
      sessionStorage.setItem('fm_reload', String(Date.now()));
    } catch {
      return;
    }
    e.preventDefault();
    location.reload();
  });
}
