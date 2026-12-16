/** Every area a role can be granted, with the access the built-in roles start with. */
export type Level = 'view' | 'edit';

export interface ModuleDef {
  key: string;
  label: string;
  group: string;
  /** roles that start with view access; omit when the module has no view level */
  view?: string[];
  /** roles that start with edit access; omit when the module is read-only */
  edit?: string[];
}

const STAFF = ['BARISTA', 'MANAGER', 'SUPERVISOR', 'OPS_HEAD', 'CBO', 'SCM', 'FINANCE', 'WAREHOUSE_EXEC'];
const WH = 'WAREHOUSE_EXEC';
const CUSTOMER_SIDE = ['OPS_HEAD', 'CBO', 'FINANCE', 'SCM'];
const GOODS_SIDE = ['SCM', 'CBO', 'FINANCE'];
const SITE_ENTRY = ['BARISTA', 'MANAGER', 'SUPERVISOR', 'OPS_HEAD'];
const RAISERS = [...SITE_ENTRY, 'SCM'];

export const MODULES = [
  { key: 'dashboard', label: 'Dashboard', group: 'Overview', view: STAFF },
  { key: 'consumption', label: 'Daily consumption', group: 'Site operations', view: SITE_ENTRY, edit: SITE_ENTRY },
  { key: 'stock', label: 'Stock (sites and warehouses)', group: 'Site operations', view: [...SITE_ENTRY, 'CBO', 'SCM', WH] },
  { key: 'indents', label: 'Indents other than milk (view and raise)', group: 'Site operations', view: [...SITE_ENTRY, 'CBO', 'SCM', WH], edit: RAISERS },
  { key: 'milk_indents', label: 'Milk indents (view and raise)', group: 'Milk', view: [...SITE_ENTRY, 'CBO', 'SCM', WH], edit: RAISERS },
  { key: 'buy_locally', label: 'Buy locally (no approval; also needs Milk indents view)', group: 'Milk', edit: RAISERS },
  { key: 'milk_reports', label: 'Milk reports', group: 'Milk', view: ['MANAGER', 'SUPERVISOR', 'OPS_HEAD', 'CBO', 'SCM', 'FINANCE'] },
  { key: 'planner', label: 'Tomorrow’s requirement', group: 'Site operations', view: ['MANAGER', 'SUPERVISOR', 'OPS_HEAD', 'CBO', 'SCM'] },
  { key: 'local_purchases', label: 'Local purchases', group: 'Site operations', view: [...RAISERS, 'CBO'], edit: RAISERS },
  { key: 'stock_counts', label: 'Stock count', group: 'Site operations', view: ['MANAGER', 'SUPERVISOR', 'OPS_HEAD', 'SCM', WH], edit: ['MANAGER', 'SUPERVISOR', 'OPS_HEAD', 'SCM', WH] },
  { key: 'transfers', label: 'Transfers (submit)', group: 'Site operations', view: ['SUPERVISOR', 'OPS_HEAD', 'SCM', WH], edit: ['SUPERVISOR', 'OPS_HEAD', 'SCM'] },
  { key: 'transfer_approve', label: 'Approve transfers', group: 'Site operations', edit: ['SCM'] },
  { key: 'dispatches', label: 'Delivery challans (create)', group: 'Supply chain', view: [...SITE_ENTRY, 'CBO', 'SCM', WH], edit: ['SCM', WH] },
  { key: 'dc_approve', label: 'Approve delivery challans', group: 'Supply chain', edit: ['SCM'] },
  { key: 'dispatch_receive', label: 'Site GRN (receive milk, DCs and direct supply)', group: 'Supply chain', edit: ['BARISTA', 'MANAGER', 'SUPERVISOR', 'SCM'] },
  { key: 'purchase_orders', label: 'Purchase orders', group: 'Supply chain', view: ['SCM', 'CBO', 'FINANCE', 'VENDOR', 'OPS_HEAD', WH], edit: ['SCM'] },
  { key: 'po_ack', label: 'Acknowledge purchase orders', group: 'Supply chain', edit: ['VENDOR', 'SCM'] },
  { key: 'grn', label: 'GRN against purchase orders', group: 'Supply chain', edit: ['SCM', 'MANAGER', 'SUPERVISOR', WH] },
  { key: 'payables', label: 'Vendor payables', group: 'Finance', view: ['FINANCE', 'SCM', 'CBO', 'VENDOR'], edit: ['FINANCE'] },
  { key: 'receivables', label: 'Sales invoices', group: 'Sales', view: ['FINANCE', 'CBO', 'OPS_HEAD'], edit: ['FINANCE'] },
  { key: 'receipts', label: 'Customer payments and ageing', group: 'Sales', view: ['FINANCE', 'CBO'] },
  { key: 'payment_terms', label: 'Payment terms', group: 'Sales', view: CUSTOMER_SIDE, edit: ['FINANCE'] },
  { key: 'attendance', label: 'Attendance (site sheets)', group: 'People', view: ['MANAGER', 'SUPERVISOR', 'OPS_HEAD', 'CBO'], edit: ['MANAGER', 'SUPERVISOR', 'OPS_HEAD'] },
  { key: 'my_attendance', label: 'My attendance (check in / out)', group: 'People', edit: SITE_ENTRY },
  { key: 'employees', label: 'Employees', group: 'People', view: ['MANAGER', 'SUPERVISOR', 'OPS_HEAD', 'CBO'], edit: ['OPS_HEAD', 'SUPERVISOR'] },
  { key: 'deployments', label: 'Deployments', group: 'People', view: ['MANAGER', 'SUPERVISOR', 'OPS_HEAD', 'CBO'], edit: ['OPS_HEAD', 'SUPERVISOR', 'MANAGER'] },
  { key: 'reports', label: 'Reports other than milk', group: 'Insights', view: ['MANAGER', 'SUPERVISOR', 'OPS_HEAD', 'CBO', 'SCM', 'FINANCE'] },
  { key: 'regions', label: 'Region master', group: 'Masters', view: CUSTOMER_SIDE, edit: [] },
  { key: 'customers', label: 'Customer master', group: 'Masters', view: CUSTOMER_SIDE, edit: ['FINANCE'] },
  { key: 'sites', label: 'Site master', group: 'Masters', view: CUSTOMER_SIDE, edit: ['OPS_HEAD'] },
  { key: 'warehouses', label: 'Warehouse master', group: 'Masters', view: [...CUSTOMER_SIDE, WH], edit: ['SCM'] },
  { key: 'items', label: 'Items, goods types, units and categories', group: 'Masters', view: [...GOODS_SIDE, WH], edit: ['SCM'] },
  { key: 'vendors', label: 'Vendor master', group: 'Masters', view: GOODS_SIDE, edit: ['SCM', 'FINANCE'] },
  { key: 'vendor_rates', label: 'Vendor rates', group: 'Masters', view: GOODS_SIDE, edit: ['SCM'] },
  { key: 'customer_rates', label: 'Customer rates', group: 'Masters', view: GOODS_SIDE, edit: ['FINANCE', 'CBO'] },
  { key: 'site_levels', label: 'Site reorder levels', group: 'Masters', view: [...GOODS_SIDE, 'OPS_HEAD', 'SUPERVISOR'], edit: ['OPS_HEAD', 'SUPERVISOR', 'SCM'] },
  { key: 'users', label: 'Users', group: 'Administration', view: [], edit: [] },
  { key: 'hierarchy', label: 'Hierarchy map', group: 'Administration', view: ['OPS_HEAD', 'CBO', 'SCM'], edit: [] },
  { key: 'settings', label: 'Indent approval chain', group: 'Administration', edit: [] },
  { key: 'audit', label: 'Audit log', group: 'Administration', view: [] },
  { key: 'problems', label: 'Problem log (errors and reports)', group: 'Administration', view: [], edit: [] },
] as const satisfies readonly ModuleDef[];

export type ModuleKey = (typeof MODULES)[number]['key'];

interface Gate {
  path: string;
  module: ModuleKey;
  level?: Level;
  /** view access to any of these modules also opens the path; the route then limits what is returned */
  orView?: ModuleKey[];
  /** edit access to any of these modules also opens the path */
  orEdit?: ModuleKey[];
}

/** What each GET path needs; checked in order, so more specific paths come first. */
export const VIEW_GATES: Gate[] = [
  { path: '/dashboard', module: 'dashboard' },
  { path: '/consumption', module: 'consumption' },
  { path: '/stock', module: 'stock' },
  { path: '/indents', module: 'indents', orView: ['milk_indents'] },
  { path: '/milk', module: 'milk_indents' },
  // the indent form shows stock and suggested quantities from the planner
  { path: '/planner', module: 'planner', orEdit: ['indents', 'milk_indents'] },
  { path: '/local-purchases', module: 'local_purchases' },
  { path: '/stock-counts', module: 'stock_counts' },
  { path: '/transfers', module: 'transfers' },
  { path: '/dispatches', module: 'dispatches' },
  { path: '/purchase-orders', module: 'purchase_orders' },
  { path: '/purchase-orders-helper', module: 'purchase_orders', level: 'edit' },
  { path: '/grns', module: 'purchase_orders' },
  { path: '/site-receipts', module: 'indents', orView: ['milk_indents'] },
  { path: '/finance/vendor-bills', module: 'payables' },
  { path: '/finance/vendor-payments', module: 'payables' },
  { path: '/finance/client-invoices', module: 'receivables' },
  { path: '/finance/client-receipts', module: 'receipts' },
  { path: '/finance/ageing', module: 'receipts' },
  { path: '/attendance/me', module: 'my_attendance', level: 'edit' },
  { path: '/attendance', module: 'attendance' },
  { path: '/employees', module: 'employees' },
  { path: '/deployment-gaps', module: 'employees' },
  { path: '/deployments', module: 'deployments' },
  { path: '/reports', module: 'reports', orView: ['milk_reports'] },
  { path: '/regions', module: 'regions' },
  { path: '/clients', module: 'customers' },
  { path: '/sites', module: 'sites' },
  { path: '/warehouses', module: 'warehouses' },
  { path: '/items', module: 'items' },
  { path: '/goods-types', module: 'items' },
  { path: '/units', module: 'items' },
  { path: '/item-categories', module: 'items' },
  { path: '/payment-terms', module: 'payment_terms' },
  { path: '/vendors', module: 'vendors' },
  { path: '/vendor-rates', module: 'vendor_rates' },
  { path: '/client-rates', module: 'customer_rates' },
  { path: '/site-item-settings', module: 'site_levels' },
  { path: '/users', module: 'users' },
  { path: '/hierarchy', module: 'hierarchy' },
  { path: '/roles', module: 'users' },
  { path: '/audit', module: 'audit' },
  { path: '/problems', module: 'problems' },
];
