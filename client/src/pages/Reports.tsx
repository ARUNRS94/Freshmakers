import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { qs } from '../lib/api';
import { useApi, useQueryState } from '../lib/hooks';
import { addDays, litres, money, moneyShort, num, today } from '../lib/format';
import { Card, ErrorBox, PageHeader } from '../components/ui';
import { SliceBar, defaultRange, type Slicer } from '../components/Filters';
import { DataTable, type Column } from '../components/DataTable';

const DIM_LABEL: Record<string, string> = { d: 'Date', month: 'Month', region: 'Region', client: 'Customer', site: 'Site', item: 'Item', category: 'Goods type', vendor: 'Vendor', status: 'Status', employee: 'Employee' };
const MONEY = /value|amount|billed|paid|balance|overdue|received|margin$|rate/;
const label = (k: string) => k.replace(/_/g, ' ').replace(/pct$/, '%').replace(/^./, (c) => c.toUpperCase());
const dimKey = (g: string) => (g === 'd' ? 'date' : g);

const LITRES = /^litres/;

/** What fills each report, shown when it has nothing yet */
const EMPTY: Record<string, string> = {
  consumption: 'No consumption entered for these dates. This report fills in from Daily consumption.',
  milk_consumption: 'No milk consumption entered for these dates. This report fills in from Daily consumption.',
  milk_purchases: 'No milk received in these dates. This report fills in from site GRNs.',
  milk_stock: 'No milk stock movement in these dates. This report fills in from site GRNs and Daily consumption.',
  milk_payables: 'No milk bills in these dates. Each site GRN makes one.',
  milk_payments: 'No milk payments in these dates. This report fills in from Vendor payables.',
  supply: 'No delivery challans in these dates.',
};

/** All reports, or only the milk ones on the Milk reports page */
export default function Reports({ milk }: { milk?: boolean }) {
  const [query, set] = useQueryState({ key: milk ? 'milk_indents' : 'indents' });
  const { data: all, loading: listing, error: listError } = useApi<any[]>('/reports');
  const defs = milk ? all?.filter((d) => d.group === 'milk') : all;
  const def = defs?.find((d) => d.key === query.key) ?? defs?.[0];
  // milk is ordered for tomorrow and this report goes by the day it is needed, so it has to look a day ahead
  const aheadOf = (key?: string) => (key === 'milk_indents' ? 1 : 0);
  const ahead = aheadOf(def?.key);
  const f: Record<string, string> = { ...defaultRange(30, ahead), ...query, key: def?.key ?? query.key };
  const groupBy = f.group_by ?? def?.default_group ?? def?.dims.find((d: string) => d !== 'd' && d !== 'month') ?? 'region';
  const { data, loading, error } = useApi<any>(def ? `/reports/${f.key}${qs({ ...f, key: undefined, group_by: groupBy })}` : null);

  const dims: string[] = data?.group_by ?? [];
  const measures: string[] = data?.measures ?? [];
  const firstMoney = (def?.group === 'milk' && measures.find((m) => m.startsWith('litres_'))) || (measures.find((m) => MONEY.test(m) && !m.endsWith('pct') && m !== 'avg_rate' && m !== 'min_rate' && m !== 'max_rate') ?? measures[0]);
  const [chartMeasure] = [f.measure && measures.includes(f.measure) ? f.measure : firstMoney];

  const cols: Column[] = [
    ...dims.map((g, i) => ({ key: dimKey(g), label: DIM_LABEL[g] ?? g, primary: i === 0 })),
    ...(dims.includes('item') ? [{ key: 'uom', label: 'UOM' }] : []),
    ...measures.map((m) => ({
      key: m, label: label(m), align: 'right' as const,
      sum: !/pct|avg|min|max/.test(m),
      render: (r: any) => (r[m] === null || r[m] === undefined ? '—' : LITRES.test(m) ? litres(r[m]) : MONEY.test(m) ? money(r[m], m.includes('rate')) : /pct/.test(m) ? `${num(r[m])}%` : num(r[m])),
    })),
  ];

  const isMilk = def?.group === 'milk';
  const has = (d: string) => !isMilk || def.dims.includes(d);
  const slicers: Slicer[] = [...(has('site') ? ['region', 'client', 'site'] as Slicer[] : []), ...(isMilk ? [] : ['category' as Slicer]), 'item', ...(has('vendor') ? ['vendor' as Slicer] : []), ...(def?.dated !== false ? ['dates' as Slicer] : [])];
  const chartRows = (data?.rows ?? []).slice(0, 25).map((r: any) => ({ ...r, _label: dims.map((g) => r[dimKey(g)]).join(' · ') }));
  const isMoney = MONEY.test(chartMeasure ?? '');
  const timeSeries = dims.length === 1 && (dims[0] === 'd' || dims[0] === 'month');

  return (
    <>
      {milk ? <PageHeader title="Milk reports" subtitle="Daily consumption, orders against deliveries, purchases and vendor payments for milk" />
        : <PageHeader title="Reports" subtitle="Slice any dataset by region, company, site, item, vendor and time" />}
      <Card>
        <div className="form-grid">
          <label className="field">
            <span className="field-label">Report</span>
            <select className="input" value={f.key} onChange={(e) => set({ key: e.target.value, group_by: undefined, measure: undefined, ...([today(), addDays(today(), 1)].includes(query.to) ? { to: addDays(today(), aheadOf(e.target.value)) } : {}), ...(milk ? { region_id: undefined, client_id: undefined, site_id: undefined, vendor_id: undefined } : {}) })}>
              {defs?.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
            </select>
          </label>
          <div className="field span-2">
            <span className="field-label">Group by (pick one or more)</span>
            <div className="row gap">
              {def?.dims.map((g: string) => {
                const on = groupBy.split(',').includes(g);
                return (
                  <button key={g} type="button" className={`btn btn-sm ${on ? '' : 'btn-ghost'}`}
                    onClick={() => {
                      const cur = groupBy.split(',').filter(Boolean);
                      const next = on ? cur.filter((x) => x !== g) : [...cur, g];
                      set({ group_by: (next.length ? next : [g]).join(',') });
                    }}>{DIM_LABEL[g] ?? g}</button>
                );
              })}
            </div>
          </div>
        </div>
      </Card>
      <SliceBar values={f} set={set} show={slicers} milkOnly={isMilk} ahead={ahead} />
      <ErrorBox>{error || listError}</ErrorBox>
      {chartRows.length > 1 && chartMeasure && (
        <Card title={`${label(chartMeasure)} by ${dims.map((g) => DIM_LABEL[g]).join(' · ')}${(data?.rows.length ?? 0) > 25 ? ' (top 25 rows)' : ''}`}
          actions={<select className="input" style={{ width: 'auto' }} value={chartMeasure} onChange={(e) => set({ measure: e.target.value })} aria-label="Chart measure">
            {measures.map((m) => <option key={m} value={m}>{label(m)}</option>)}
          </select>}>
          <div className="chart-box" style={{ height: timeSeries ? 280 : Math.max(220, chartRows.length * 28) }}>
            <ResponsiveContainer>
              {timeSeries ? (
                <BarChart data={chartRows} margin={{ left: 0, right: 8 }}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="_label" stroke="var(--muted)" fontSize={11} tickLine={false} axisLine={false} minTickGap={16} />
                  <YAxis stroke="var(--muted)" fontSize={11} tickLine={false} axisLine={false} width={56} tickFormatter={(v) => (isMoney ? moneyShort(v) : num(v))} />
                  <Tooltip formatter={(v: any) => (isMoney ? money(v) : num(v))} cursor={{ fill: 'var(--surface-2)' }} contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8 }} />
                  <Bar dataKey={chartMeasure} name={label(chartMeasure)} fill="var(--chart-1)" radius={[4, 4, 0, 0]} />
                </BarChart>
              ) : (
                <BarChart data={chartRows} layout="vertical" margin={{ left: 0, right: 12 }}>
                  <CartesianGrid stroke="var(--border)" horizontal={false} />
                  <XAxis type="number" stroke="var(--muted)" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v) => (isMoney ? moneyShort(v) : num(v))} />
                  <YAxis type="category" dataKey="_label" stroke="var(--muted)" fontSize={11} tickLine={false} axisLine={false} width={140} tickFormatter={(v: string) => (v.length > 22 ? v.slice(0, 21) + '…' : v)} />
                  <Tooltip formatter={(v: any) => (isMoney ? money(v) : num(v))} cursor={{ fill: 'var(--surface-2)' }} contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8 }} />
                  <Bar dataKey={chartMeasure} name={label(chartMeasure)} fill="var(--chart-1)" radius={[0, 4, 4, 0]} />
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      <Card pad={false} title={data?.label}>
        <DataTable loading={loading || listing} rows={data?.rows} empty={EMPTY[f.key] ?? 'Nothing recorded for these dates and filters'} columns={cols} exportName={`report-${f.key}`} rowKey={(_, i) => i} pageSize={100} />
      </Card>
    </>
  );
}
