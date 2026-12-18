import { useState } from 'react';
import { siteLabel } from '../lib/format';
import { useLookups, type Lookups } from '../lib/hooks';
import { addDays, isoDate, today } from '../lib/format';
import { Icon } from './ui';

export type Slicer = 'region' | 'client' | 'site' | 'dates' | 'category' | 'item' | 'vendor' | 'warehouse';

interface Props {
  values: Record<string, string>;
  set: (p: Record<string, string | undefined>) => void;
  show: Slicer[];
  extra?: React.ReactNode;
  /** for milk pages: only milk items, and only customers, sites and vendors with a milk supply mapped */
  milkOnly?: boolean;
  /** days past today that periods run to, for things dated ahead such as milk needed tomorrow */
  ahead?: number;
}

const PRESETS = [
  { label: '7D', days: 7 },
  { label: '30D', days: 30 },
  { label: '90D', days: 90 },
];

export function defaultRange(days = 30, ahead = 0) {
  return { from: addDays(today(), -(days - 1)), to: addDays(today(), ahead) };
}

/** Each list offers only what is mapped to the sites this person can see and to the other filters chosen:
 *  customers and regions that have such a site, vendors who deliver there, and the items those vendors supply.
 *  What is already chosen always stays in its list. */
function filterOptions(lk: Lookups | null, v: Record<string, string>, milk?: boolean) {
  if (!lk) return { regions: [], clients: [], sites: [], vendors: [], items: [], goodsTypes: [] };
  const is = (id: number, chosen?: string) => String(id) === chosen;
  const any = (id: number, chosen?: string) => !chosen || is(id, chosen);
  const milkIds = new Set(lk.items.filter((i) => i.is_milk).map((i) => i.id));
  const shops = (x: Lookups['vendors'][number]) => x.vendor_type === 'LOCAL_MARKET';
  const sellsMilk = (x: Lookups['vendors'][number]) => x.item_ids.some((i) => milkIds.has(i));
  const suppliers = lk.vendors.filter((x) => !shops(x) && (!milk || (x.site_ids.length > 0 && sellsMilk(x))));
  // a vendor with no sites listed delivers to every site, except on milk pages, which go by the mapping alone
  const delivers = (x: Lookups['vendors'][number], siteId: number) => (!milk && !x.site_ids.length) || x.site_ids.includes(siteId);
  const vendor = lk.vendors.find((x) => is(x.id, v.vendor_id));
  const reach = lk.sites.filter((s) => (!milk || suppliers.some((x) => delivers(x, s.id))) && (!vendor || shops(vendor) || delivers(vendor, s.id)));
  const regionSites = reach.filter((s) => any(s.region_id, v.region_id));
  const clientSites = regionSites.filter((s) => any(s.client_id, v.client_id));
  const here = clientSites.filter((s) => any(s.id, v.site_id));
  const around = lk.sites.filter((s) => any(s.region_id, v.region_id) && any(s.client_id, v.client_id) && any(s.id, v.site_id));
  const serving = suppliers.filter((x) => around.some((s) => delivers(x, s.id)));
  const from = vendor && !shops(vendor) ? [vendor] : suppliers.filter((x) => here.some((s) => delivers(x, s.id)));
  const supplied = new Set(from.flatMap((x) => x.item_ids));
  const mapped = lk.vendors.some((x) => x.item_ids.length > 0); // until products are mapped to vendors, every item is offered
  const items = lk.items.filter((i) => is(i.id, v.item_id) || ((!milk || i.is_milk) && (!mapped || supplied.has(i.id))));
  return {
    regions: lk.regions.filter((r) => is(r.id, v.region_id) || reach.some((s) => s.region_id === r.id)),
    clients: lk.clients.filter((c) => is(c.id, v.client_id) || regionSites.some((s) => s.client_id === c.id)),
    sites: lk.sites.filter((s) => is(s.id, v.site_id) || clientSites.includes(s)),
    vendors: lk.vendors.filter((x) => is(x.id, v.vendor_id) || shops(x) || serving.includes(x)),
    items: items.filter((i) => is(i.id, v.item_id) || !v.category || i.category === v.category),
    goodsTypes: lk.goods_types.filter((g) => g.code === v.category || items.some((i) => i.category === g.code)),
  };
}

/** From and to dates with quick periods. With `days`, single days too: yesterday, today and tomorrow. */
export function DateRange({ values: v, set, ahead = 0, days }: { values: Record<string, string>; set: Props['set']; ahead?: number; days?: boolean }) {
  const end = addDays(today(), ahead);
  const monthStart = isoDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const single = [{ label: 'Yesterday', day: addDays(today(), -1) }, { label: 'Today', day: today() }, { label: 'Tomorrow', day: addDays(today(), 1) }];
  return (
    <div className="date-range">
      <input type="date" className="input" value={v.from ?? ''} max={v.to} aria-label="From date" onChange={(e) => set({ from: e.target.value })} />
      <span className="muted">to</span>
      <input type="date" className="input" value={v.to ?? ''} min={v.from} aria-label="To date" onChange={(e) => set({ to: e.target.value })} />
      {days && (
        <div className="seg">
          {single.map((p) => <button key={p.label} type="button" onClick={() => set({ from: p.day, to: p.day })} className={v.from === p.day && v.to === p.day ? 'active' : ''}>{p.label}</button>)}
        </div>
      )}
      <div className="seg">
        {PRESETS.map((p) => (
          <button key={p.label} type="button" onClick={() => set(defaultRange(p.days, ahead))}
            className={v.from === defaultRange(p.days, ahead).from && v.to === end ? 'active' : ''}>{p.label}</button>
        ))}
        <button type="button" onClick={() => set({ from: monthStart, to: end })} className={v.from === monthStart && v.to === end ? 'active' : ''}>MTD</button>
      </div>
    </div>
  );
}

export function SliceBar({ values: v, set, show, extra, milkOnly, ahead = 0 }: Props) {
  const lk = useLookups();
  const [open, setOpen] = useState(false);
  const has = (s: Slicer) => show.includes(s);
  const opts = filterOptions(lk, v, milkOnly);
  const { clients, sites } = opts;
  const active = ['region_id', 'client_id', 'site_id', 'category', 'item_id', 'vendor_id', 'warehouse_id'].filter((k) => v[k]).length;
  return (
    <div className={`slicebar ${open ? 'open' : ''}`}>
      <button className="btn btn-ghost btn-sm slicebar-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Icon name="filter" size={15} /> Filters {active > 0 && <span className="pill">{active}</span>}
      </button>
      <div className="slicebar-fields">
        {has('region') && (
          <select className="input" value={v.region_id ?? ''} aria-label="Region" onChange={(e) => set({ region_id: e.target.value, client_id: undefined, site_id: undefined })}>
            <option value="">All regions</option>
            {opts.regions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        )}
        {has('client') && (
          <select className="input" value={v.client_id ?? ''} aria-label="Customer" onChange={(e) => set({ client_id: e.target.value, site_id: undefined })}>
            <option value="">All customers</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        {has('site') && (
          <select className="input" value={v.site_id ?? ''} aria-label="Site" onChange={(e) => set({ site_id: e.target.value })}>
            <option value="">All sites ({sites.length})</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{siteLabel(s)}</option>)}
          </select>
        )}
        {has('warehouse') && (
          <select className="input" value={v.warehouse_id ?? ''} aria-label="Warehouse" onChange={(e) => set({ warehouse_id: e.target.value })}>
            <option value="">All warehouses</option>
            {lk?.warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        )}
        {has('category') && (
          <select className="input" value={v.category ?? ''} aria-label="Goods type" onChange={(e) => set({ category: e.target.value, item_id: undefined })}>
            <option value="">All goods</option>
            {opts.goodsTypes.map((g) => <option key={g.code} value={g.code}>{g.name}</option>)}
          </select>
        )}
        {has('item') && (
          <select className="input" value={v.item_id ?? ''} aria-label="Item" onChange={(e) => set({ item_id: e.target.value })}>
            <option value="">All items</option>
            {opts.items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
        )}
        {has('vendor') && (
          <select className="input" value={v.vendor_id ?? ''} aria-label="Vendor" onChange={(e) => set({ vendor_id: e.target.value })}>
            <option value="">All vendors</option>
            {opts.vendors.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        )}
        {has('dates') && <DateRange values={v} set={set} ahead={ahead} />}
        {extra}
        {active > 0 && (
          <button className="btn btn-ghost btn-sm" onClick={() => set({ region_id: undefined, client_id: undefined, site_id: undefined, category: undefined, item_id: undefined, vendor_id: undefined, warehouse_id: undefined })}>
            Clear
          </button>
        )}
      </div>
    </div>
  );
}
