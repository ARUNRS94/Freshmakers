import { Link } from 'react-router-dom';
import { useApi, useQueryState } from '../lib/hooks';
import { qs } from '../lib/api';
import { fmtDate, litres, money, num, qty } from '../lib/format';
import { Card, ErrorBox, Icon, Kpi, PageHeader, Spinner } from '../components/ui';
import { QUICK } from '../components/Layout';
import { DateRange, SliceBar, defaultRange } from '../components/Filters';
import { useAuth } from '../lib/auth';

/** A quantity per unit, since litres and kilos cannot be added together */
const inUnits = (rows: { uom: string; qty: number }[]) => rows.map((r) => (r.uom === 'LTR' ? litres(r.qty) : qty(r.qty, r.uom))).join(' + ') || '0';

export default function Dashboard() {
  const { user, allowed } = useAuth();
  const [f, set] = useQueryState(defaultRange(30));
  const { data: d, error, loading } = useApi<any>(`/dashboard${qs({ ...f })}`);
  const quick = QUICK.filter((i) => i.module !== 'consumption' && allowed(i.module!, i.level));
  const openIndents = allowed('indents') && !(d?.open.n > 0 && d.open.milk === d.open.n) ? '/indents?status=OPEN' : d && allowed('milk_indents') ? `/milk?status=ALL&from=${d.open.first ?? d.from}&to=${d.open.last ?? d.to}` : undefined;
  return (
    <>
      <PageHeader title={`Hello, ${user?.name.split(' ')[0]}`} subtitle={d ? `${fmtDate(d.from)} – ${fmtDate(d.to)} · ${user?.siteIds ? `${user.siteIds.length} assigned site(s)` : 'All sites'}` : 'Operations overview'} />
      {quick.length > 0 && (
        <div className="quick-tiles">
          {quick.map((i) => <Link key={i.to} to={i.to} className="quick-tile"><Icon name={i.icon} size={22} /> {i.label}</Link>)}
        </div>
      )}
      <Card className="dash-dates">
        <DateRange values={f} set={set} days />
      </Card>
      <SliceBar values={f} set={set} show={['region', 'client', 'site', 'category', 'item']} />
      <ErrorBox>{error}</ErrorBox>
      {loading && !d ? <Spinner /> : d && (
        <div className="kpis">
          <Kpi label="Total indent qty" value={inUnits(d.indent.qty)} sub={`${num(d.indent.n)} ${d.indent.n === 1 ? 'indent' : 'indents'} needed in these dates`} icon="clipboard" tone="blue" />
          <Kpi label="GRN qty" value={inUnits(d.grn.qty)} sub="received at sites in these dates" icon="truck" tone="teal" />
          <Kpi label="Open indents" value={num(d.open.n)} sub={d.open.overdue > 0 ? <span className="text-red">{d.open.overdue} overdue</span> : 'right now, any date'} icon="alert" tone="amber" to={openIndents} />
          <Kpi label="GRN value" value={money(d.grn.value)} sub="before GST" icon="rupee" tone="green" />
          <Kpi label="Total indent value" value={money(d.indent.value)} sub="at agreed rates, before GST" icon="rupee" tone="blue" />
        </div>
      )}
    </>
  );
}
