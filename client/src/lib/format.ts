const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const numf = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });

export const money = (v: unknown, decimals = false) => (v === null || v === undefined || v === '' ? '—' : (decimals ? inr2 : inr).format(Number(v)));
export const qty = (v: unknown, uom?: string) => (v === null || v === undefined || v === '' ? '—' : `${numf.format(Number(v))}${uom ? ' ' + uom : ''}`);
export const num = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : numf.format(Number(v)));

/** Litres as people say them: 12.5 is "12 L 500 ml" */
export function litres(v: unknown) {
  const ml = Math.round(Number(v ?? 0) * 1000);
  const a = Math.abs(ml);
  const l = Math.floor(a / 1000);
  return (ml < 0 ? '-' : '') + ([l ? `${l.toLocaleString('en-IN')} L` : '', a % 1000 ? `${a % 1000} ml` : ''].filter(Boolean).join(' ') || '0 L');
}

/** Litres of each milk across some indents, by name */
export function milkTotals(indents: any[], field = 'qty'): [string, number][] {
  const m = new Map<string, number>();
  for (const r of indents) for (const l of r.lines ?? []) m.set(l.item_name, (m.get(l.item_name) ?? 0) + Number(l[field] ?? 0));
  return [...m].sort((a, b) => a[0].localeCompare(b[0]));
}

/** Whether a vendor can be asked for an item; a vendor with no products listed is not restricted */
export const supplies = (v: { item_ids: number[] }, itemId: number) => !v.item_ids.length || v.item_ids.includes(itemId);

/** Whether a vendor delivers to a site; a vendor with no sites listed is not restricted */
export const serves = (v: { site_ids?: number[] }, siteId: number | string | undefined) => !siteId || !v.site_ids?.length || v.site_ids.includes(Number(siteId));

/** Compact money for KPI tiles: ₹1.2 Cr, ₹4.5 L, ₹12.3 K */
export function moneyShort(v: unknown) {
  const n = Number(v ?? 0);
  const a = Math.abs(n);
  if (a >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `₹${(n / 1e5).toFixed(1)} L`;
  if (a >= 1e3) return `₹${(n / 1e3).toFixed(1)} K`;
  return `₹${n.toFixed(0)}`;
}

/** Milk can be ordered for today and the next 7 days, so a holiday can be skipped (the server checks the same) */
export const MILK_DAYS_AHEAD = 7;

/** A day as "Fri, 19 Dec", with Today or Tomorrow in front where it is one */
export function dayLabel(d: string) {
  const name = new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' });
  return d === today() ? `Today, ${name}` : d === addDays(today(), 1) ? `Tomorrow, ${name}` : name;
}

/** The days milk can be ordered for, from `from` days ahead to the last */
export const milkDays = (from = 0) => Array.from({ length: MILK_DAYS_AHEAD + 1 - from }, (_, n) => addDays(today(), n + from)).map((d) => ({ value: d, label: dayLabel(d) }));

export function fmtDate(v: unknown) {
  if (!v) return '—';
  const s = String(v);
  const d = new Date(s.length === 10 ? s + 'T00:00:00' : s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: s.length === 10 ? '2-digit' : undefined });
}
export function fmtDateTime(v: unknown) {
  if (!v) return '—';
  const d = new Date(String(v));
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** "14:05:00" as "2:05 pm" */
export function fmtTime(v: unknown) {
  const [h, m] = String(v ?? '').split(':');
  return m ? `${Number(h) % 12 || 12}:${m} ${Number(h) < 12 ? 'am' : 'pm'}` : '';
}
/** A date with the time beside it, where one was recorded */
export const fmtDateAt = (d: unknown, t: unknown) => [fmtDate(d), fmtTime(t)].filter(Boolean).join(', ');

const pad = (n: number) => String(n).padStart(2, '0');
export const isoDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => isoDate(new Date());
export const nowTime = () => `${pad(new Date().getHours())}:${pad(new Date().getMinutes())}`;
export const addDays = (s: string, n: number) => {
  const d = new Date(s + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return isoDate(d);
};

/** How a site is shown in lists: code - site name - customer */
export const siteLabel = (s: { code?: string | null; name: string; client_name?: string | null }) => [s.code, s.name, s.client_name].filter(Boolean).join(' - ');

/** Employee designations, most senior first; also the levels of the hierarchy map */
export const DESIGNATIONS = ['Ops Head', 'SCM Manager', 'Supervisor', 'Site Manager', 'Warehouse Executive', 'Senior Barista', 'Barista', 'Barista (Reliever)', 'Helper'];
/** Default reporting line between designations (null = top level); changeable on the Hierarchy map */
export const DESIGNATION_PARENTS: Record<string, string | null> = {
  'Ops Head': null,
  'SCM Manager': null,
  Supervisor: 'Ops Head',
  'Site Manager': 'Supervisor',
  'Warehouse Executive': 'SCM Manager',
  'Senior Barista': 'Site Manager',
  Barista: 'Site Manager',
  'Barista (Reliever)': 'Supervisor',
  Helper: 'Site Manager',
};

export const ROLE_LABEL: Record<string, string> = {
  ADMIN: 'Admin', BARISTA: 'Barista', MANAGER: 'Site Manager', SUPERVISOR: 'Supervisor', OPS_HEAD: 'Ops Head',
  CBO: 'CBO', SCM: 'Supply Chain', VENDOR: 'Vendor', FINANCE: 'Finance',
};

/** An indent's status in words; a short delivery counts as fulfilled with less */
export const indentStatus = (s: string) => (s === 'PARTIAL' ? 'FULFILLED WITH LESS QTY' : s);

export const STATUS_TONE: Record<string, 'green' | 'amber' | 'red' | 'blue' | 'gray' | 'teal'> = {
  OK: 'green', LOW: 'amber', OUT: 'red',
  DRAFT: 'gray', PENDING: 'amber', APPROVED: 'blue', PARTIAL: 'teal', 'FULFILLED WITH LESS QTY': 'teal', FULFILLED: 'green', CLOSED: 'gray', REJECTED: 'red', CANCELLED: 'gray',
  OPEN: 'amber', RECEIVED: 'green', IN_TRANSIT: 'blue', PAID: 'green', PENDING_APPROVAL: 'amber',
  DIRECT: 'teal', WAREHOUSE: 'blue',
  P: 'green', A: 'red', HD: 'amber', L: 'blue', WO: 'gray', OT: 'teal',
  SUPPLY: 'blue', MRP: 'teal', STORE: 'amber', REGULAR: 'blue', LOCAL_MARKET: 'amber',
  high: 'red', medium: 'amber', low: 'blue',
  URGENT: 'red', HIGH: 'amber', NORMAL: 'gray', LOW_PRIORITY: 'gray',
};

export const ATT_LABEL: Record<string, string> = { P: 'Present', A: 'Absent', HD: 'Half day', L: 'Leave', WO: 'Week off', OT: 'Overtime' };

export function downloadCsv(name: string, columns: { key: string; label: string }[], rows: any[]) {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [columns.map((c) => esc(c.label)).join(','), ...rows.map((r) => columns.map((c) => esc(r[c.key])).join(','))].join('\n');
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${name}-${today()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
