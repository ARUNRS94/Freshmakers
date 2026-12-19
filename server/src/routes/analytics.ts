import { Router, type Request } from 'express';
import { q, one, Where } from '../lib/db.js';
import { canSeeIndent, hasAccess, indentKinds, siteFilters } from '../lib/auth.js';
import { WAITING } from '../lib/stock.js';
import { SUPERVISOR } from './operations.js';
import { bad, date, forbidden, num, today, addDays } from '../lib/http.js';

const r = Router();

function range(req: Request) {
  const to = date(req.query.to) ?? today();
  const from = date(req.query.from) ?? addDays(to, -29);
  if (from > to) throw bad('From date must be before To date');
  return { from, to };
}

/* ================================================================ DASHBOARD */
r.get('/dashboard', async (req, res) => {
  const { from, to } = range(req);
  const itemId = num(req.query.item_id);
  const category = req.query.category ? String(req.query.category) : null;
  const byItem = (w: Where) => {
    if (itemId) w.add('it.id = ?', itemId);
    if (category) w.add('it.category = ?', category);
  };
  const kinds = indentKinds(req.user);

  // ---- indents needed in the period (the day milk is wanted, which GRNs match up with),
  //      valued at the rate paid, else the agreed rate, else the item's standard rate
  const wi = siteFilters(req, new Where());
  wi.add('i.kind = ANY(?)', kinds);
  wi.add(`i.status NOT IN ('DRAFT','REJECTED','CANCELLED')`);
  wi.add('i.required_date >= ?', from);
  wi.add('i.required_date <= ?', to);
  byItem(wi);
  const raised = await q<{ uom: string; qty: number; value: number; ids: number[] }>(
    `SELECT it.uom, SUM(x.qty) qty, SUM(x.qty * COALESCE(paid.rate, agreed.rate, it.std_purchase_rate, 0)) value, array_agg(DISTINCT i.id) ids
     FROM indents i JOIN sites s ON s.id=i.site_id JOIN indent_lines l ON l.indent_id=i.id JOIN items it ON it.id=l.item_id
     CROSS JOIN LATERAL (SELECT COALESCE(l.qty_approved, l.qty_requested) qty) x
     LEFT JOIN LATERAL (SELECT SUM(g.qty*g.rate)/NULLIF(SUM(g.qty),0) rate FROM (
         SELECT sl.qty, sl.rate FROM site_receipt_lines sl WHERE sl.indent_line_id=l.id
         UNION ALL SELECT pl.qty, pl.rate FROM local_purchase_lines pl JOIN local_purchases lp ON lp.id=pl.lp_id WHERE lp.indent_id=i.id AND pl.item_id=l.item_id) g) paid ON TRUE
     LEFT JOIN LATERAL (SELECT vr.rate FROM vendor_item_rates vr WHERE vr.item_id=l.item_id AND vr.effective_from <= i.required_date
         ORDER BY (vr.vendor_id IS NOT DISTINCT FROM i.vendor_id) DESC, EXISTS (SELECT 1 FROM vendor_sites vs WHERE vs.vendor_id=vr.vendor_id AND vs.site_id=i.site_id) DESC,
           vr.effective_from DESC LIMIT 1) agreed ON TRUE
     ${wi.sql} GROUP BY it.uom ORDER BY qty DESC`, wi.params);

  // ---- goods received at sites in the period: vendor deliveries, delivery challans and local purchases
  const wg = siteFilters(req, new Where());
  wg.add(`l.txn_type IN ('GRN','DISPATCH_IN','LOCAL_PURCHASE')`);
  wg.add('l.txn_date >= ?', from);
  wg.add('l.txn_date <= ?', to);
  byItem(wg);
  const received = await q<{ uom: string; qty: number; value: number }>(
    `SELECT it.uom, SUM(l.qty) qty, SUM(l.qty*l.rate) value FROM stock_ledger l JOIN sites s ON s.id=l.site_id JOIN items it ON it.id=l.item_id
     ${wg.sql} GROUP BY it.uom ORDER BY qty DESC`, wg.params);

  // ---- open now, whenever raised
  const wo = siteFilters(req, new Where());
  wo.add('i.kind = ANY(?)', kinds);
  wo.add(WAITING);
  if (itemId || category) {
    const c = [itemId && `it.id = ${wo.p(itemId)}`, category && `it.category = ${wo.p(category)}`].filter(Boolean).join(' AND ');
    wo.add(`EXISTS (SELECT 1 FROM indent_lines l JOIN items it ON it.id=l.item_id WHERE l.indent_id=i.id AND ${c})`);
  }
  const open = await one(
    `SELECT COUNT(*)::int n, COUNT(*) FILTER (WHERE i.kind='MILK')::int milk, COUNT(*) FILTER (WHERE i.required_date < CURRENT_DATE)::int overdue,
            MIN(i.required_date) first, MAX(i.required_date) last
     FROM indents i JOIN sites s ON s.id=i.site_id ${wo.sql}`, wo.params);

  const sum = (rows: { value: number }[]) => rows.reduce((a, x) => a + Number(x.value), 0);
  const qtyOf = (rows: { uom: string; qty: number }[]) => rows.map(({ uom, qty }) => ({ uom, qty }));
  res.json({
    from, to, open,
    indent: { n: new Set(raised.flatMap((x) => x.ids)).size, qty: qtyOf(raised), value: sum(raised) },
    grn: { qty: qtyOf(received), value: sum(received) },
  });
});

/* =================================================================== ALERTS */
r.get('/alerts', async (req, res) => {
  const u = req.user;
  const alerts: { type: string; severity: 'high' | 'medium' | 'low'; title: string; detail: string; link?: string }[] = [];
  const mk = () => siteFilters(req, new Where());

  // only alerts whose page the person can open
  if (u.role !== 'VENDOR' && u.role !== 'FINANCE') {
    const w = mk();
    const low = !hasAccess(u, 'stock') ? [] : await q(
      `SELECT s.id site_id, s.name site, i.name item, i.uom, st.qty, COALESCE(sis.reorder_level,i.reorder_level) rl
       FROM v_site_stock st JOIN sites s ON s.id=st.site_id JOIN items i ON i.id=st.item_id
       LEFT JOIN site_item_settings sis ON sis.site_id=st.site_id AND sis.item_id=st.item_id
       WHERE st.qty <= COALESCE(sis.reorder_level,i.reorder_level) ${w.and} ORDER BY st.qty, s.name LIMIT 200`, w.params);
    for (const x of low)
      alerts.push({ type: 'REORDER', severity: x.qty <= 0 ? 'high' : 'medium', title: `${x.item} ${x.qty <= 0 ? 'out of stock' : 'below reorder level'}`,
        detail: `${x.site}: ${x.qty} ${x.uom} (reorder at ${x.rl})`, link: `/stock?site_id=${x.site_id}` });

    const wo = mk();
    wo.add('i.kind = ANY(?)', indentKinds(u));
    const od = await q(`SELECT i.id, i.kind, i.indent_no, s.name site, i.required_date FROM indents i JOIN sites s ON s.id=i.site_id
       WHERE ${WAITING} AND i.required_date < CURRENT_DATE ${wo.and} ORDER BY i.required_date LIMIT 100`, wo.params);
    for (const x of od)
      alerts.push({ type: 'INDENT_OVERDUE', severity: 'high', title: `Indent ${x.indent_no} overdue`, detail: `${x.site}, required ${x.required_date}`, link: `/${x.kind === 'MILK' ? 'milk' : 'indents'}/${x.id}` });

    const wt = mk();
    const transit = !hasAccess(u, 'dispatches') ? [] : await q(`SELECT d.id, d.dispatch_no, s.name site, d.dispatch_date FROM dispatches d JOIN sites s ON s.id=d.site_id
       WHERE d.status='IN_TRANSIT' AND d.dispatch_date < CURRENT_DATE - 1 ${wt.and} LIMIT 100`, wt.params);
    for (const x of transit)
      alerts.push({ type: 'DISPATCH_PENDING', severity: 'medium', title: `Dispatch ${x.dispatch_no} not acknowledged`, detail: `${x.site}, sent ${x.dispatch_date}`, link: `/dispatches/${x.id}` });

    if (['BARISTA', 'MANAGER', 'SUPERVISOR', 'OPS_HEAD', 'ADMIN'].includes(u.role) && hasAccess(u, 'consumption')) {
      const wm = mk();
      const missing = await q(`SELECT s.id, s.name FROM sites s WHERE s.active
         AND EXISTS (SELECT 1 FROM stock_ledger l WHERE l.site_id=s.id)
         AND NOT EXISTS (SELECT 1 FROM consumption c WHERE c.site_id=s.id AND c.entry_date=CURRENT_DATE-1) ${wm.and} ORDER BY s.name LIMIT 50`, wm.params);
      for (const x of missing)
        alerts.push({ type: 'CONSUMPTION_MISSING', severity: 'low', title: 'Yesterday’s consumption not entered', detail: x.name, link: `/consumption?site_id=${x.id}` });
    }
  }

  if (['SCM', 'ADMIN', 'CBO'].includes(u.role) && hasAccess(u, 'purchase_orders')) {
    const wl = await q(
      `SELECT w.name wh, i.name item, i.uom, COALESCE(st.qty,0) qty, i.wh_reorder_level rl, i.min_order_qty moq
       FROM warehouses w CROSS JOIN items i LEFT JOIN v_wh_stock st ON st.warehouse_id=w.id AND st.item_id=i.id
       WHERE w.active AND i.active AND i.category<>'STORE' AND COALESCE(st.qty,0) <= i.wh_reorder_level AND i.wh_reorder_level > 0
       ORDER BY qty LIMIT 100`);
    for (const x of wl)
      alerts.push({ type: 'WH_REORDER', severity: x.qty <= 0 ? 'high' : 'medium', title: `Warehouse: reorder ${x.item}`,
        detail: `${x.wh}: ${x.qty} ${x.uom} (reorder at ${x.rl}, MOQ ${x.moq})`, link: '/purchase-orders/new' });
    const late = await q(`SELECT p.id, p.po_no, v.name vendor, p.expected_date FROM purchase_orders p JOIN vendors v ON v.id=p.vendor_id
       WHERE p.status IN ('OPEN','PARTIAL') AND p.expected_date < CURRENT_DATE ORDER BY p.expected_date LIMIT 50`);
    for (const x of late)
      alerts.push({ type: 'PO_LATE', severity: 'medium', title: `PO ${x.po_no} delivery late`, detail: `${x.vendor}, expected ${x.expected_date}`, link: `/purchase-orders/${x.id}` });
    const exp = await q(`SELECT i.name item, gl.batch_no, gl.expiry_date FROM grn_lines gl JOIN items i ON i.id=gl.item_id
       WHERE gl.expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 7 ORDER BY gl.expiry_date LIMIT 50`);
    for (const x of exp)
      alerts.push({ type: 'EXPIRY', severity: 'medium', title: `${x.item} expiring soon`, detail: `Batch ${x.batch_no ?? '-'} expires ${x.expiry_date}` });
  }

  if (['FINANCE', 'ADMIN', 'CBO'].includes(u.role)) {
    const due = !hasAccess(u, 'payables') ? [] : await q(`SELECT b.id, b.bill_no, v.name vendor, b.due_date, b.balance FROM v_vendor_bill_status b JOIN vendors v ON v.id=b.vendor_id
       WHERE b.status<>'PAID' AND b.due_date <= CURRENT_DATE + 3 ORDER BY b.due_date LIMIT 100`);
    for (const x of due)
      alerts.push({ type: 'VENDOR_DUE', severity: x.due_date < today() ? 'high' : 'medium',
        title: `${x.due_date < today() ? 'Overdue' : 'Due soon'}: pay ${x.vendor}`, detail: `Bill ${x.bill_no}, ₹${x.balance.toFixed(2)} due ${x.due_date}`, link: '/finance/payables' });
    const rec = !hasAccess(u, 'receivables') ? [] : await q(`SELECT i.invoice_no, c.name client, i.due_date, i.balance FROM v_client_invoice_status i JOIN clients c ON c.id=i.client_id
       WHERE i.status<>'PAID' AND i.due_date < CURRENT_DATE ORDER BY i.due_date LIMIT 100`);
    for (const x of rec)
      alerts.push({ type: 'CLIENT_OVERDUE', severity: 'medium', title: `Collect from ${x.client}`, detail: `Invoice ${x.invoice_no}, ₹${x.balance.toFixed(2)} overdue since ${x.due_date}`, link: '/sales/invoices' });
  }

  if (u.role === 'VENDOR') {
    const open = await q(`SELECT id, po_no, expected_date, vendor_ack FROM purchase_orders WHERE vendor_id=$1 AND status IN ('OPEN','PARTIAL')`, [u.vendor_id ?? -1]);
    for (const x of open)
      alerts.push({ type: 'PO_OPEN', severity: x.vendor_ack ? 'low' : 'medium', title: `PO ${x.po_no} ${x.vendor_ack ? 'open' : 'awaiting your acknowledgement'}`,
        detail: `Deliver by ${x.expected_date}`, link: `/purchase-orders/${x.id}` });
  }

  // approvals waiting on me
  if (['MANAGER', 'SUPERVISOR', 'OPS_HEAD', 'CBO', 'SCM', 'ADMIN', 'WAREHOUSE_EXEC', 'BARISTA'].includes(u.role)) {
    const w = mk();
    if (u.role === 'WAREHOUSE_EXEC') w.add(`i.status IN ('APPROVED','PARTIAL') AND i.route='WAREHOUSE'`);
    else if (u.role === 'ADMIN') w.add(`i.status='PENDING'`);
    else w.add(`i.status='PENDING' AND i.current_stage = ?`, u.role);
    const n = await one<any>(`SELECT COUNT(*) FILTER (WHERE i.kind<>'MILK')::int n FROM indents i JOIN sites s ON s.id=i.site_id ${w.sql}`, w.params);
    // milk waits for the person it was sent to (else any Ops Head), wherever its site is
    n.milk = (await one<{ n: number }>(`SELECT COUNT(*)::int n FROM indents i WHERE i.kind='MILK' AND i.status='PENDING'
      AND ${u.role === 'ADMIN' ? 'TRUE' : '(i.approver_id = $1 OR (i.approver_id IS NULL AND i.current_stage = $2 AND ($3::int[] IS NULL OR i.site_id = ANY($3))))'}`,
      u.role === 'ADMIN' ? [] : [u.id, u.role, u.siteIds]))!.n;
    if (n.milk && canSeeIndent(u, 'MILK')) alerts.unshift({ type: 'ACTION', severity: 'high', title: `${n.milk} milk indent${n.milk > 1 ? 's' : ''} to approve`,
      detail: 'Approve them together and download the list as a PDF', link: '/milk?status=PENDING&mine=true' });
    if (n.n && canSeeIndent(u, 'GENERAL')) alerts.unshift({ type: 'ACTION', severity: 'high', title: `${n.n} indent${n.n > 1 ? 's' : ''} need your action`,
      detail: u.role === 'WAREHOUSE_EXEC' ? 'Approved indents waiting for a delivery challan' : 'Waiting for your approval', link: '/indents?awaiting_me=true' });
  }
  if (hasAccess(u, 'problems')) {
    const n = await one<{ n: number; reported: number }>(`SELECT COUNT(*)::int n, COUNT(*) FILTER (WHERE source='REPORT')::int reported FROM problem_log WHERE resolved_at IS NULL AND last_at > now() - INTERVAL '30 days'`);
    if (n!.n) alerts.push({ type: 'PROBLEMS', severity: n!.reported ? 'high' : 'medium', title: `${n!.n} open problem${n!.n > 1 ? 's' : ''} in the app`,
      detail: n!.reported ? `${n!.reported} reported by staff` : 'Errors the app caught by itself', link: '/problems' });
  }
  if (hasAccess(u, 'dc_approve', 'edit')) {
    const n = await one<{ n: number }>(`SELECT COUNT(*)::int n FROM dispatches WHERE status='PENDING_APPROVAL'`);
    if (n!.n) alerts.unshift({ type: 'ACTION', severity: 'high', title: `${n!.n} delivery challan${n!.n > 1 ? 's' : ''} to approve`,
      detail: 'Stock leaves the warehouse once you approve', link: '/dispatches?status=PENDING_APPROVAL' });
  }
  if (hasAccess(u, 'transfer_approve', 'edit')) {
    const n = await one<{ n: number }>(`SELECT COUNT(*)::int n FROM stock_transfers WHERE status='PENDING'`);
    if (n!.n) alerts.unshift({ type: 'ACTION', severity: 'high', title: `${n!.n} stock transfer${n!.n > 1 ? 's' : ''} to approve`,
      detail: 'Stock moves once you approve', link: '/transfers' });
  }

  const order = { high: 0, medium: 1, low: 2 };
  alerts.sort((a, b) => (a.type === 'ACTION' ? -1 : b.type === 'ACTION' ? 1 : order[a.severity] - order[b.severity]));
  res.json(alerts);
});

/* ================================================================== REPORTS */
interface ReportDef {
  label: string;
  /** SQL with {where} placeholder; must expose d (date) and dimension columns */
  sql: string;
  dateCol?: string;
  siteAlias?: string;
  dims: string[];
  measures: Record<string, string>;
  itemCol?: string;
  vendorCol?: string;
  categoryCol?: string;
  /** milk reports also have their own page */
  group?: 'milk';
  defaultGroup?: string;
  /** columns of the CSV, which has a line per record whatever the screen is grouped by */
  detail?: string[];
}

const SITE_DIMS = `rg.name region, c.name client, s.name site`;
const SITE_JOIN = `JOIN sites s ON s.id = X.site_id JOIN clients c ON c.id=s.client_id JOIN regions rg ON rg.id=s.region_id`;

/** Vendors mapped to site s who supply milk i; records such as consumption name no vendor themselves */
const SITE_MILK_VENDORS = `(SELECT string_agg(mv.name, ', ' ORDER BY mv.name) FROM vendors mv JOIN vendor_sites ms ON ms.vendor_id=mv.id AND ms.site_id=s.id
  WHERE mv.active AND (NOT EXISTS (SELECT 1 FROM vendor_items mi WHERE mi.vendor_id=mv.id) OR EXISTS (SELECT 1 FROM vendor_items mi WHERE mi.vendor_id=mv.id AND mi.item_id=i.id)))`;
/** The GRN and site behind vendor bill b */
const BILL_SITE = `JOIN vendor_bills vb ON vb.id=b.id LEFT JOIN site_receipts bsr ON bsr.id=vb.site_receipt_id LEFT JOIN local_purchases blp ON blp.id=vb.lp_id
          LEFT JOIN grns bg ON bg.id=vb.grn_id LEFT JOIN purchase_orders bpo ON bpo.id=bg.po_id
          LEFT JOIN sites s ON s.id=COALESCE(bsr.site_id, blp.site_id, bpo.site_id) LEFT JOIN clients c ON c.id=s.client_id LEFT JOIN regions rg ON rg.id=s.region_id`;
const BILL_DIMS = `s.code site_code, ${SITE_DIMS}, COALESCE(bsr.receipt_no, blp.lp_no, bg.grn_no) grn_no, b.bill_no`;

const REPORTS: Record<string, ReportDef> = {
  consumption: {
    label: 'Consumption & wastage',
    sql: `SELECT x.entry_date d, ${SITE_DIMS}, i.name item, i.uom, i.category::text category, x.qty_used, x.qty_wasted,
                 x.qty_used * COALESCE(lr.rate, i.std_purchase_rate) used_value, x.qty_wasted * COALESCE(lr.rate, i.std_purchase_rate) wasted_value
          FROM consumption x ${SITE_JOIN.replace(/X\./g, 'x.')} JOIN items i ON i.id=x.item_id
          LEFT JOIN LATERAL (SELECT rate FROM stock_ledger l WHERE l.ref_type='CONSUMPTION' AND l.ref_id=x.id LIMIT 1) lr ON TRUE {where}`,
    dateCol: 'x.entry_date', siteAlias: 's', itemCol: 'i.id', categoryCol: 'i.category',
    dims: ['d', 'month', 'region', 'client', 'site', 'item', 'category'],
    measures: { qty_used: 'SUM(qty_used)', qty_wasted: 'SUM(qty_wasted)', used_value: 'SUM(used_value)', wasted_value: 'SUM(wasted_value)',
      wastage_pct: 'ROUND(100*SUM(qty_wasted)/NULLIF(SUM(qty_used)+SUM(qty_wasted),0),2)' },
  },
  supply: {
    label: 'Supply to sites (dispatch)',
    sql: `SELECT x.dispatch_date d, ${SITE_DIMS}, i.name item, i.uom, i.category::text category, x.status::text status,
                 l.qty_dispatched, COALESCE(l.qty_received,0) qty_received,
                 CASE WHEN x.status='RECEIVED' THEN l.qty_dispatched-COALESCE(l.qty_received,0) ELSE 0 END qty_short,
                 l.qty_dispatched*l.cost_rate cost_value, COALESCE(l.qty_received,0)*l.sale_rate sale_value
          FROM dispatches x JOIN dispatch_lines l ON l.dispatch_id=x.id ${SITE_JOIN.replace(/X\./g, 'x.')} JOIN items i ON i.id=l.item_id
          {where} AND x.status<>'CANCELLED'`,
    dateCol: 'x.dispatch_date', siteAlias: 's', itemCol: 'i.id', categoryCol: 'i.category',
    dims: ['d', 'month', 'region', 'client', 'site', 'item', 'category', 'status'],
    measures: { qty_dispatched: 'SUM(qty_dispatched)', qty_received: 'SUM(qty_received)', qty_short: 'SUM(qty_short)',
      cost_value: 'SUM(cost_value)', sale_value: 'SUM(sale_value)', margin: 'SUM(sale_value)-SUM(cost_value)' },
  },
  purchase: {
    label: 'Purchase orders: ordered vs received',
    sql: `SELECT x.po_date d, v.name vendor, i.name item, i.uom, i.category::text category, x.status::text status,
                 l.qty_ordered, l.qty_received, GREATEST(l.qty_ordered-l.qty_received,0) qty_pending,
                 l.qty_ordered*l.rate ordered_value, l.qty_received*l.rate received_value, l.rate
          FROM purchase_orders x JOIN po_lines l ON l.po_id=x.id JOIN vendors v ON v.id=x.vendor_id JOIN items i ON i.id=l.item_id
          {where} AND x.status<>'CANCELLED'`,
    dateCol: 'x.po_date', itemCol: 'i.id', vendorCol: 'v.id', categoryCol: 'i.category',
    dims: ['d', 'month', 'vendor', 'item', 'category', 'status'],
    measures: { qty_ordered: 'SUM(qty_ordered)', qty_received: 'SUM(qty_received)', qty_pending: 'SUM(qty_pending)',
      ordered_value: 'SUM(ordered_value)', received_value: 'SUM(received_value)',
      fill_rate_pct: 'ROUND(100*SUM(qty_received)/NULLIF(SUM(qty_ordered),0),1)', avg_rate: 'ROUND(SUM(ordered_value)/NULLIF(SUM(qty_ordered),0),2)' },
  },
  local_purchase: {
    label: 'Local market purchases',
    sql: `SELECT x.purchase_date d, ${SITE_DIMS}, v.name vendor, i.name item, i.uom, i.category::text category, x.reason status,
                 l.qty, l.qty*l.rate amount, l.rate
          FROM local_purchases x JOIN local_purchase_lines l ON l.lp_id=x.id ${SITE_JOIN.replace(/X\./g, 'x.')}
          JOIN vendors v ON v.id=x.vendor_id JOIN items i ON i.id=l.item_id {where}`,
    dateCol: 'x.purchase_date', siteAlias: 's', itemCol: 'i.id', vendorCol: 'v.id', categoryCol: 'i.category',
    dims: ['d', 'month', 'region', 'client', 'site', 'vendor', 'item', 'category', 'status'],
    measures: { qty: 'SUM(qty)', amount: 'SUM(amount)', avg_rate: 'ROUND(SUM(amount)/NULLIF(SUM(qty),0),2)', entries: 'COUNT(*)' },
  },
  indents: {
    label: 'Indents (open / closed, fulfilment)',
    sql: `SELECT x.indent_date d, ${SITE_DIMS}, i.name item, i.uom, i.category::text category, CASE x.status WHEN 'PARTIAL' THEN 'Fulfilled with less qty' ELSE x.status::text END status,
                 l.qty_requested, COALESCE(l.qty_approved,l.qty_requested) qty_approved, l.qty_fulfilled, x.id indent_id,
                 CASE WHEN x.status IN ('DRAFT','PENDING','APPROVED','PARTIAL') THEN 1 ELSE 0 END is_open,
                 CASE WHEN x.closed_at IS NOT NULL THEN EXTRACT(EPOCH FROM (x.closed_at - x.created_at))/3600 END tat_hours
          FROM indents x JOIN indent_lines l ON l.indent_id=x.id ${SITE_JOIN.replace(/X\./g, 'x.')} JOIN items i ON i.id=l.item_id {where}`,
    dateCol: 'x.indent_date', siteAlias: 's', itemCol: 'i.id', categoryCol: 'i.category',
    dims: ['d', 'month', 'region', 'client', 'site', 'item', 'category', 'status'],
    measures: { indents: 'COUNT(DISTINCT indent_id)', open_indents: 'COUNT(DISTINCT CASE WHEN is_open=1 THEN indent_id END)',
      qty_requested: 'SUM(qty_requested)', qty_approved: 'SUM(qty_approved)', qty_fulfilled: 'SUM(qty_fulfilled)',
      fulfilment_pct: 'ROUND(100*SUM(LEAST(qty_fulfilled,qty_approved))/NULLIF(SUM(qty_approved),0),1)' },
  },
  stock: {
    label: 'Current site stock',
    sql: `SELECT CURRENT_DATE d, ${SITE_DIMS}, i.name item, i.uom, i.category::text category,
                 x.qty, x.qty*COALESCE(x.avg_rate,i.std_purchase_rate) value,
                 CASE WHEN x.qty <= COALESCE(sis.reorder_level,i.reorder_level) THEN 1 ELSE 0 END below_reorder
          FROM v_site_stock x ${SITE_JOIN.replace(/X\./g, 'x.')} JOIN items i ON i.id=x.item_id
          LEFT JOIN site_item_settings sis ON sis.site_id=x.site_id AND sis.item_id=x.item_id {where}`,
    siteAlias: 's', itemCol: 'i.id', categoryCol: 'i.category',
    dims: ['region', 'client', 'site', 'item', 'category'],
    measures: { qty: 'SUM(qty)', value: 'SUM(value)', items_below_reorder: 'SUM(below_reorder)' },
  },
  vendor_payments: {
    label: 'Vendor payables (vendor & RM wise)',
    sql: `SELECT b.bill_date d, v.name vendor, i.name item, i.uom, i.category::text category, b.status::text status,
                 l.amount billed, l.amount*COALESCE(b.paid/NULLIF(b.amount+b.tax_amount,0),0) paid,
                 l.amount*(1-COALESCE(b.paid/NULLIF(b.amount+b.tax_amount,0),0)) balance,
                 CASE WHEN b.status<>'PAID' AND b.due_date<CURRENT_DATE THEN l.amount*(1-COALESCE(b.paid/NULLIF(b.amount+b.tax_amount,0),0)) ELSE 0 END overdue,
                 l.qty
          FROM v_vendor_bill_status b JOIN vendor_bill_lines l ON l.bill_id=b.id JOIN vendors v ON v.id=b.vendor_id JOIN items i ON i.id=l.item_id {where}`,
    dateCol: 'b.bill_date', itemCol: 'i.id', vendorCol: 'v.id', categoryCol: 'i.category',
    dims: ['d', 'month', 'vendor', 'item', 'category', 'status'],
    measures: { qty: 'SUM(qty)', billed: 'SUM(billed)', paid: 'SUM(paid)', balance: 'SUM(balance)', overdue: 'SUM(overdue)' },
  },
  client_receivables: {
    label: 'Customer billing & receivables',
    sql: `SELECT x.invoice_date d, ${SITE_DIMS}, x.status::text status, x.amount+x.tax_amount billed, x.received, x.balance,
                 CASE WHEN x.status<>'PAID' AND x.due_date<CURRENT_DATE THEN x.balance ELSE 0 END overdue, x.id invoice_id
          FROM v_client_invoice_status x ${SITE_JOIN.replace(/X\./g, 'x.')} {where}`,
    dateCol: 'x.invoice_date', siteAlias: 's',
    dims: ['d', 'month', 'region', 'client', 'site', 'status'],
    measures: { invoices: 'COUNT(DISTINCT invoice_id)', billed: 'SUM(billed)', received: 'SUM(received)', balance: 'SUM(balance)', overdue: 'SUM(overdue)' },
  },
  price_comparison: {
    label: 'Purchase price: vendor vs local market',
    sql: `SELECT x.d, x.vendor, i.name item, i.uom, i.category::text category, x.status, x.qty, x.qty*x.rate amount, i.std_sale_rate
          FROM (
            SELECT g.grn_date d, v.name vendor, gl.item_id, 'VENDOR' status, gl.qty_received qty, gl.rate
              FROM grn_lines gl JOIN grns g ON g.id=gl.grn_id JOIN purchase_orders p ON p.id=g.po_id JOIN vendors v ON v.id=p.vendor_id
            UNION ALL
            SELECT lp.purchase_date, v.name, l.item_id, 'LOCAL_MARKET', l.qty, l.rate
              FROM local_purchase_lines l JOIN local_purchases lp ON lp.id=l.lp_id JOIN vendors v ON v.id=lp.vendor_id
          ) x JOIN items i ON i.id=x.item_id {where}`,
    dateCol: 'x.d', itemCol: 'i.id', categoryCol: 'i.category',
    dims: ['month', 'vendor', 'item', 'category', 'status'],
    measures: { qty: 'SUM(qty)', amount: 'SUM(amount)', avg_rate: 'ROUND(SUM(amount)/NULLIF(SUM(qty),0),2)',
      min_rate: 'ROUND(MIN(amount/NULLIF(qty,0)),2)', max_rate: 'ROUND(MAX(amount/NULLIF(qty,0)),2)' },
  },
  margin: {
    label: 'Margin: sale vs cost',
    sql: `SELECT x.dispatch_date d, ${SITE_DIMS}, i.name item, i.uom, i.category::text category,
                 COALESCE(l.qty_received,l.qty_dispatched) qty, COALESCE(l.qty_received,l.qty_dispatched)*l.cost_rate cost_value,
                 COALESCE(l.qty_received,l.qty_dispatched)*l.sale_rate sale_value
          FROM dispatches x JOIN dispatch_lines l ON l.dispatch_id=x.id ${SITE_JOIN.replace(/X\./g, 'x.')} JOIN items i ON i.id=l.item_id
          {where} AND x.status<>'CANCELLED'`,
    dateCol: 'x.dispatch_date', siteAlias: 's', itemCol: 'i.id', categoryCol: 'i.category',
    dims: ['month', 'region', 'client', 'site', 'item', 'category'],
    measures: { qty: 'SUM(qty)', cost_value: 'SUM(cost_value)', sale_value: 'SUM(sale_value)', margin: 'SUM(sale_value)-SUM(cost_value)',
      margin_pct: 'ROUND(100*(SUM(sale_value)-SUM(cost_value))/NULLIF(SUM(sale_value),0),1)' },
  },
  attendance: {
    label: 'Attendance',
    sql: `SELECT x.att_date d, ${SITE_DIMS}, e.name employee, e.designation category, x.status,
                 CASE WHEN x.status IN ('P','OT') THEN 1 WHEN x.status='HD' THEN 0.5 ELSE 0 END present_days,
                 CASE WHEN x.status='A' THEN 1 ELSE 0 END absent_days, CASE WHEN x.status='L' THEN 1 ELSE 0 END leave_days
          FROM attendance x ${SITE_JOIN.replace(/X\./g, 'x.')} JOIN employees e ON e.id=x.employee_id {where}`,
    dateCol: 'x.att_date', siteAlias: 's',
    dims: ['d', 'month', 'region', 'client', 'site', 'employee', 'category', 'status'],
    measures: { marked: 'COUNT(*)', present_days: 'SUM(present_days)', absent_days: 'SUM(absent_days)', leave_days: 'SUM(leave_days)',
      attendance_pct: 'ROUND(100*SUM(present_days)/NULLIF(COUNT(*),0),1)' },
  },
  milk_consumption: {
    label: 'Milk: daily consumption', group: 'milk',
    sql: `SELECT x.entry_date d, ${SITE_DIMS}, s.code site_code, ${SITE_MILK_VENDORS} vendor, i.name item, i.uom, x.qty_used, x.qty_wasted,
                 x.qty_used * COALESCE(lr.rate, i.std_purchase_rate) used_value, x.qty_wasted * COALESCE(lr.rate, i.std_purchase_rate) wasted_value
          FROM consumption x ${SITE_JOIN.replace(/X\./g, 'x.')} JOIN items i ON i.id=x.item_id
          LEFT JOIN LATERAL (SELECT rate FROM stock_ledger l WHERE l.ref_type='CONSUMPTION' AND l.ref_id=x.id LIMIT 1) lr ON TRUE {where} AND i.is_milk`,
    dateCol: 'x.entry_date', siteAlias: 's', itemCol: 'i.id',
    dims: ['d', 'month', 'region', 'client', 'site', 'item'],
    detail: ['d', 'region', 'client', 'site_code', 'site', 'vendor', 'item'],
    measures: { litres_used: 'SUM(qty_used)', litres_wasted: 'SUM(qty_wasted)', used_value: 'SUM(used_value)', wasted_value: 'SUM(wasted_value)',
      wastage_pct: 'ROUND(100*SUM(qty_wasted)/NULLIF(SUM(qty_used)+SUM(qty_wasted),0),2)' },
  },
  milk_indents: {
    label: 'Milk: ordered vs delivered', group: 'milk',
    sql: `SELECT x.required_date d, ${SITE_DIMS}, s.code site_code, ${SUPERVISOR('x')} supervisor, x.indent_no, to_char(x.indent_date,'YYYY-MM-DD') raised_on, to_char(x.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') applied_at, (SELECT cu.name FROM users cu WHERE cu.id=x.created_by) applied_by,
                 (SELECT au.name FROM indent_approvals a JOIN users au ON au.id=a.user_id WHERE a.indent_id=x.id AND x.status<>'PENDING' AND a.action IN ('APPROVE','SUBMIT')
                   ORDER BY a.action='APPROVE' DESC, a.acted_at DESC LIMIT 1) approved_by,
                 (SELECT string_agg(DISTINCT sr.receipt_no, ', ') FROM site_receipts sr JOIN site_receipt_lines sl ON sl.receipt_id=sr.id WHERE sl.indent_line_id=l.id) grn_no,
                 COALESCE(v.name, (SELECT string_agg(DISTINCT rv.name, ', ') FROM site_receipts sr JOIN site_receipt_lines sl ON sl.receipt_id=sr.id JOIN vendors rv ON rv.id=sr.vendor_id WHERE sl.indent_line_id=l.id), 'Not delivered yet') vendor, i.name item, i.uom, CASE x.status WHEN 'PARTIAL' THEN 'Fulfilled with less qty' ELSE x.status::text END status, x.id indent_id,
                 l.qty_requested, COALESCE(l.qty_approved,l.qty_requested) qty_approved, l.qty_fulfilled,
                 l.qty_fulfilled * COALESCE((SELECT SUM(sl.qty*sl.rate)/NULLIF(SUM(sl.qty),0) FROM site_receipt_lines sl WHERE sl.indent_line_id=l.id), i.std_purchase_rate, 0) purchase_value,
                 (SELECT MIN(sl.rate) FROM site_receipt_lines sl WHERE sl.indent_line_id=l.id) rate_min, (SELECT MAX(sl.rate) FROM site_receipt_lines sl WHERE sl.indent_line_id=l.id) rate_max,
                 CASE WHEN x.status IN ('PENDING','APPROVED','PARTIAL') THEN GREATEST(COALESCE(l.qty_approved,l.qty_requested)-l.qty_fulfilled,0) ELSE 0 END qty_pending
          FROM indents x JOIN indent_lines l ON l.indent_id=x.id ${SITE_JOIN.replace(/X\./g, 'x.')} JOIN items i ON i.id=l.item_id
          LEFT JOIN vendors v ON v.id=x.vendor_id {where} AND i.is_milk AND x.status NOT IN ('DRAFT','CANCELLED','REJECTED')`,
    dateCol: 'x.required_date', siteAlias: 's', itemCol: 'i.id',
    vendorCol: 'COALESCE(x.vendor_id, (SELECT sr.vendor_id FROM site_receipts sr JOIN site_receipt_lines sl ON sl.receipt_id=sr.id WHERE sl.indent_line_id=l.id ORDER BY sr.id DESC LIMIT 1))',
    dims: ['d', 'month', 'region', 'client', 'site', 'vendor', 'item', 'status'],
    detail: ['d', 'indent_no', 'raised_on', 'applied_at', 'applied_by', 'region', 'client', 'site_code', 'site', 'supervisor', 'vendor', 'item', 'status', 'approved_by', 'grn_no'],
    measures: { indents: 'COUNT(DISTINCT indent_id)', litres_ordered: 'SUM(qty_requested)', litres_approved: 'SUM(qty_approved)',
      litres_delivered: 'SUM(qty_fulfilled)', litres_pending: 'SUM(qty_pending)',
      delivered_pct: 'ROUND(100*SUM(LEAST(qty_fulfilled,qty_approved))/NULLIF(SUM(qty_approved),0),1)',
      // the rate on the GRNs themselves, not an average: one rate, or the lowest and highest when they differ (text)
      purchase_rate: `CASE WHEN MIN(rate_min) = MAX(rate_max) THEN to_char(MIN(rate_min), 'FM9999990.00')
        ELSE to_char(MIN(rate_min), 'FM9999990.00') || ' – ' || to_char(MAX(rate_max), 'FM9999990.00') END`,
      // rate on the GRN x litres delivered, before GST
      purchase_value: 'ROUND(SUM(purchase_value),2)' },
  },
  milk_purchases: {
    label: 'Milk: purchases by vendor', group: 'milk',
    sql: `SELECT x.d, COALESCE(rg.name, 'Warehouse') region, COALESCE(c.name, 'Warehouse') client, COALESCE(s.name, 'Warehouse') site, s.code site_code,
                 v.name vendor, i.name item, i.uom, x.status, x.doc, x.grn_no, x.bill_no, x.qty, x.qty*x.rate amount
          FROM (
            SELECT sr.receipt_date d, sr.site_id, sr.vendor_id, l.item_id, l.qty, l.rate, 'Site GRN' status, 'S' || sr.id doc, sr.receipt_no grn_no, sr.bill_no
              FROM site_receipts sr JOIN site_receipt_lines l ON l.receipt_id=sr.id
            UNION ALL
            SELECT g.grn_date, p.site_id, p.vendor_id, l.item_id, l.qty_received, l.rate, 'PO GRN', 'G' || g.id, g.grn_no, g.vendor_invoice_no
              FROM grns g JOIN grn_lines l ON l.grn_id=g.id JOIN purchase_orders p ON p.id=g.po_id
            UNION ALL
            SELECT lp.purchase_date, lp.site_id, lp.vendor_id, l.item_id, l.qty, l.rate, 'Local purchase', 'L' || lp.id, lp.lp_no, lp.bill_no
              FROM local_purchases lp JOIN local_purchase_lines l ON l.lp_id=lp.id
          ) x JOIN items i ON i.id=x.item_id JOIN vendors v ON v.id=x.vendor_id
          LEFT JOIN sites s ON s.id=x.site_id LEFT JOIN clients c ON c.id=s.client_id LEFT JOIN regions rg ON rg.id=s.region_id {where} AND i.is_milk`,
    dateCol: 'x.d', siteAlias: 's', itemCol: 'i.id', vendorCol: 'x.vendor_id',
    dims: ['d', 'month', 'vendor', 'item', 'region', 'client', 'site', 'status'],
    detail: ['d', 'region', 'client', 'site_code', 'site', 'vendor', 'item', 'status', 'grn_no', 'bill_no'],
    measures: { deliveries: 'COUNT(DISTINCT doc)', litres_bought: 'SUM(qty)', amount: 'SUM(amount)', avg_rate: 'ROUND(SUM(amount)/NULLIF(SUM(qty),0),2)' },
  },
  milk_stock: {
    label: 'Milk: daily stock movement', group: 'milk',
    sql: `SELECT x.txn_date d, ${SITE_DIMS}, s.code site_code, ${SITE_MILK_VENDORS} vendor, i.name item, i.uom, x.qty, x.txn_type
          FROM stock_ledger x ${SITE_JOIN.replace(/X\./g, 'x.')} JOIN items i ON i.id=x.item_id {where} AND i.is_milk`,
    dateCol: 'x.txn_date', siteAlias: 's', itemCol: 'i.id',
    dims: ['d', 'month', 'region', 'client', 'site', 'item'],
    detail: ['d', 'region', 'client', 'site_code', 'site', 'vendor', 'item'],
    measures: { litres_in: `COALESCE(SUM(qty) FILTER (WHERE qty>0 AND txn_type<>'ADJUSTMENT'),0)`, litres_used: `COALESCE(-SUM(qty) FILTER (WHERE txn_type='CONSUMPTION'),0)`,
      litres_wasted: `COALESCE(-SUM(qty) FILTER (WHERE txn_type='WASTAGE'),0)`,
      litres_transferred_out: `COALESCE(-SUM(qty) FILTER (WHERE qty<0 AND txn_type NOT IN ('CONSUMPTION','WASTAGE','ADJUSTMENT')),0)`,
      litres_count_adjustment: `COALESCE(SUM(qty) FILTER (WHERE txn_type='ADJUSTMENT'),0)`, litres_net_change: 'SUM(qty)' },
  },
  milk_payables: {
    label: 'Milk: vendor bills and balance due', group: 'milk',
    // each milk line carries its share of the bill's GST and of what has been paid
    sql: `SELECT b.bill_date d, to_char(b.due_date,'YYYY-MM-DD') due_date, ${BILL_DIMS}, v.name vendor, i.name item, i.uom, b.status::text status, b.id bill_id, l.qty, z.gross billed, z.gross*z.share paid,
                 z.gross*(1-z.share) balance, CASE WHEN b.status<>'PAID' AND b.due_date<CURRENT_DATE THEN z.gross*(1-z.share) ELSE 0 END overdue
          FROM v_vendor_bill_status b JOIN vendor_bill_lines l ON l.bill_id=b.id JOIN vendors v ON v.id=b.vendor_id JOIN items i ON i.id=l.item_id
          CROSS JOIN LATERAL (SELECT l.amount*(1+COALESCE(b.tax_amount/NULLIF(b.amount,0),0)) gross, COALESCE(b.paid/NULLIF(b.amount+b.tax_amount,0),0) share) z
          ${BILL_SITE} {where} AND i.is_milk`,
    dateCol: 'b.bill_date', itemCol: 'i.id', vendorCol: 'v.id', defaultGroup: 'vendor',
    dims: ['d', 'month', 'vendor', 'item', 'status'],
    detail: ['d', 'bill_no', 'due_date', 'region', 'client', 'site_code', 'site', 'vendor', 'item', 'status', 'grn_no'],
    measures: { bills: 'COUNT(DISTINCT bill_id)', litres: 'SUM(qty)', billed: 'ROUND(SUM(billed),2)', paid: 'ROUND(SUM(paid),2)', balance: 'ROUND(SUM(balance),2)', overdue: 'ROUND(SUM(overdue),2)' },
  },
  milk_payments: {
    label: 'Milk: vendor payments made', group: 'milk',
    sql: `SELECT p.pay_date d, ${BILL_DIMS}, p.reference, v.name vendor, i.name item, i.uom, p.mode status, p.id payment_id, p.amount*l.amount/NULLIF(b.amount,0) paid
          FROM vendor_payments p JOIN vendor_bills b ON b.id=p.bill_id JOIN vendor_bill_lines l ON l.bill_id=b.id
          JOIN vendors v ON v.id=p.vendor_id JOIN items i ON i.id=l.item_id
          ${BILL_SITE} {where} AND i.is_milk`,
    dateCol: 'p.pay_date', itemCol: 'i.id', vendorCol: 'v.id',
    dims: ['d', 'month', 'vendor', 'item', 'status'],
    detail: ['d', 'bill_no', 'region', 'client', 'site_code', 'site', 'vendor', 'item', 'status', 'reference', 'grn_no'],
    measures: { payments: 'COUNT(DISTINCT payment_id)', amount_paid: 'ROUND(SUM(paid),2)' },
  },
};

/** Milk reports have their own access */
const canRun = (req: Request, d: ReportDef) => hasAccess(req.user, d.group === 'milk' ? 'milk_reports' : 'reports');

r.get('/reports', (req, res) => {
  // reports without a site can only be run by people who see every site
  res.json(Object.entries(REPORTS).filter(([, d]) => canRun(req, d) && (d.siteAlias || req.user.siteIds === null)).map(([key, d]) => ({
    key, label: d.label, group: d.group ?? 'general', default_group: d.defaultGroup ?? (d.group === 'milk' ? 'd' : undefined),
    dims: d.dims, measures: Object.keys(d.measures), dated: !!d.dateCol,
  })));
});

r.get('/reports/:key', async (req, res) => {
  const def = REPORTS[req.params.key];
  if (!def) throw bad('Unknown report');
  if (!canRun(req, def)) throw forbidden();
  const w = new Where();
  if (def.siteAlias) siteFilters(req, w, def.siteAlias);
  else if (req.user.siteIds !== null) throw bad('This report is not available for your role');
  if (def.dateCol) {
    const { from, to } = range(req);
    w.add(`${def.dateCol} BETWEEN ? AND ?`, from, to);
  }
  if (req.query.item_id && def.itemCol) w.add(`${def.itemCol} = ?`, num(req.query.item_id));
  if (req.query.vendor_id && def.vendorCol) w.add(`${def.vendorCol} = ?`, num(req.query.vendor_id));
  if (req.query.category && def.categoryCol) w.add(`${def.categoryCol}::text = ?`, String(req.query.category));
  const base = def.sql.replace('{where}', w.parts.length ? w.sql : 'WHERE TRUE');

  const detail = req.query.detail === 'true' ? def.detail : undefined;
  const groupBy = detail ?? String(req.query.group_by ?? def.dims[0]).split(',').filter((g) => def.dims.includes(g));
  if (!groupBy.length) groupBy.push(def.dims[0]);
  const dimSql = groupBy.map((g) => (g === 'month' ? `to_char(d,'YYYY-MM') AS month` : g === 'd' ? `to_char(d,'YYYY-MM-DD') AS date` : g));
  if (groupBy.includes('item')) dimSql.push('MAX(uom) AS uom');
  const meas = Object.entries(def.measures).map(([k, v]) => `${v} AS ${k}`);
  const rows = await q(
    `SELECT ${[...dimSql, ...meas].join(', ')} FROM (${base}) z GROUP BY ${groupBy.map((_, i) => i + 1).join(',')}
     ORDER BY ${groupBy.map((_, i) => i + 1).join(',')} LIMIT ${detail ? 50000 : 5000}`, w.params);
  res.json({ key: req.params.key, label: def.label, group_by: groupBy, measures: Object.keys(def.measures), rows });
});

export default r;
