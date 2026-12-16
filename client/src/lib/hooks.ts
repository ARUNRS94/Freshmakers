import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from './api';

export function useApi<T = any>(path: string | null) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);

  const load = useCallback(() => {
    if (!path) {
      setLoading(false);
      return;
    }
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    api<T>(path)
      .then((d) => n === seq.current && setData(d))
      .catch((e) => n === seq.current && setError(e.message))
      .finally(() => n === seq.current && setLoading(false));
  }, [path]);

  useEffect(load, [load]);
  return { data, error, loading, reload: load, setData };
}

export interface Lookups {
  regions: { id: number; name: string }[];
  clients: { id: number; name: string; code: string; region_id: number }[];
  sites: { id: number; name: string; code: string; city: string | null; client_id: number; region_id: number; client_name: string }[];
  items: { id: number; code: string; name: string; category: string; category_id: number | null; route: string; uom: string; min_order_qty: number; reorder_level: number;
    std_purchase_rate: number; std_sale_rate: number; mrp: number | null; gst_rate: number; is_milk: boolean }[];
  vendors: { id: number; code: string; name: string; vendor_type: string; payment_terms_days: number; lead_time_days: number;
    /** products this vendor supplies; empty means not restricted */
    item_ids: number[];
    /** sites this vendor delivers to; empty means not restricted */
    site_ids: number[] }[];
  warehouses: { id: number; code: string; name: string }[];
  employees: { id: number; code: string; name: string; designation: string }[];
  goods_types: { code: string; name: string }[];
  units: { code: string; name: string }[];
  item_categories: { id: number; name: string; route: string }[];
  payment_terms: { id: number; name: string; days: number }[];
}

let lookupCache: Promise<Lookups> | null = null;
/** dropdowns currently on screen, so a change can refresh them in place */
const lookupListeners = new Set<(d: Lookups) => void>();

function loadLookups() {
  const p = api<Lookups>('/lookups');
  lookupCache = p;
  p.then((d) => {
    if (lookupCache === p) lookupListeners.forEach((l) => l(d)); // an older, slower load must not win
  }).catch(() => {
    if (lookupCache === p) lookupCache = null;
  });
  return p;
}

/** Call after adding or changing a record that appears in dropdowns */
export function invalidateLookups() {
  lookupCache = null;
  if (lookupListeners.size) loadLookups();
}

/** Lookups belong to the signed-in user (their sites), so they must not outlive a sign-out */
export function clearLookups() {
  lookupCache = null;
}

export function useLookups() {
  const [data, setData] = useState<Lookups | null>(null);
  useEffect(() => {
    lookupListeners.add(setData);
    (lookupCache ?? loadLookups()).then(setData).catch(() => {});
    return () => {
      lookupListeners.delete(setData);
    };
  }, []);
  return data;
}

/** Warns before the tab is closed or reloaded while entries are unsaved */
export function useUnsavedWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
}

const SITE_KEY = 'fm_site';

function storedSite() {
  try {
    return localStorage.getItem(SITE_KEY) ?? '';
  } catch {
    return '';
  }
}

/** The site to enter data for: `override` if given, else the last one chosen, else the user's first site */
export function useSite(override?: string) {
  const lk = useLookups();
  const [picked, setPicked] = useState(storedSite);
  const sites = lk?.sites ?? [];
  const known = sites.some((s) => String(s.id) === picked);
  const siteId = override || (known ? picked : sites.length ? String(sites[0].id) : '');
  const choose = useCallback((id: string) => {
    setPicked(id);
    try {
      localStorage.setItem(SITE_KEY, id);
    } catch {
      /* storage unavailable: the choice lasts until reload */
    }
  }, []);
  return [siteId, choose] as const;
}

/** State mirrored into the URL query string (so filters survive refresh and links work) */
export function useQueryState(defaults: Record<string, string> = {}) {
  const [sp, setSp] = useSearchParams();
  const values: Record<string, string> = { ...defaults };
  sp.forEach((v, k) => (values[k] = v));
  const set = useCallback(
    (patch: Record<string, string | undefined>) => {
      setSp(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === undefined || v === '') next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSp],
  );
  return [values, set] as const;
}

export function useMediaQuery(q: string) {
  const [m, setM] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const h = () => setM(mq.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, [q]);
  return m;
}
