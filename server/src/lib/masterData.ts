import type { PoolClient } from 'pg';
import { one } from './db.js';
import type { ModuleKey } from './access.js';

export interface Ref {
  table: string;
  /** columns a cell may match, in priority order */
  match: string[];
  /** column written on export */
  show: string;
  noun: string;
  /** column stored on the record (default id), e.g. a goods type is stored by its code */
  value?: string;
}

export interface MasterField {
  column: string;
  label: string;
  type?: 'text' | 'int' | 'number' | 'date' | 'bool' | 'enum' | 'email';
  /** needed when creating a record */
  required?: boolean;
  /** part of the natural key used to find an existing record */
  key?: boolean;
  options?: string[];
  ref?: Ref;
  max?: number;
  todayIfBlank?: boolean;
  /** the cell holds several codes, kept in a linking table instead of a column; what is listed replaces what was there */
  list?: { table: string; own: string; other: string };
  /** usual values, named in the template; a match in any letter case is saved with this spelling */
  suggest?: string[];
  /** extra help in the template's hint row */
  note?: string;
  /** one example, or one for each example row */
  example: string | string[];
}

export interface MasterDef {
  key: string;
  label: string;
  /** shown beside the master and in its import window */
  note?: string;
  table: string;
  /** app route where single records are edited */
  manage: string;
  /** access module that controls viewing and importing */
  module: ModuleKey;
  /** masters that must already hold the records this one refers to */
  needs: string[];
  fields: MasterField[];
  /** primary key columns (default id); updates match on these */
  pk?: string[];
  /** column holding the site, so site-scoped users only see and import their own sites */
  siteColumn?: string;
  /** when set, an import only updates existing records, and this says where new ones are made */
  noCreate?: string;
  /** extra per-row check run inside the import transaction; returns a problem or nothing */
  check?: (values: Record<string, unknown>, found: Record<string, any> | undefined, db: PoolClient) => Promise<string | undefined>;
}

const REGION: Ref = { table: 'regions', match: ['name', 'code'], show: 'name', noun: 'region' };
const CLIENT: Ref = { table: 'clients', match: ['code'], show: 'code', noun: 'customer' };
const ITEM: Ref = { table: 'items', match: ['code'], show: 'code', noun: 'item' };
const GOODS_TYPE: Ref = { table: 'goods_types', match: ['code', 'name'], show: 'code', noun: 'goods type', value: 'code' };
const UNIT: Ref = { table: 'units', match: ['code', 'name'], show: 'code', noun: 'unit', value: 'code' };
const ITEM_CATEGORY: Ref = { table: 'item_categories', match: ['name'], show: 'name', noun: 'item category' };
const EMPLOYEE: Ref = { table: 'employees', match: ['code'], show: 'code', noun: 'employee' };
const PAYMENT_TERM: Ref = { table: 'payment_terms', match: ['name'], show: 'name', noun: 'payment term' };
const SITE: Ref = { table: 'sites', match: ['code'], show: 'code', noun: 'site' };
const VENDOR: Ref = { table: 'vendors', match: ['code'], show: 'code', noun: 'vendor' };

/** Units that count as litres, which milk products must use */
/** Named milk, measured in litres and in a category the vendor delivers straight to sites */
export async function looksLikeMilk(db: PoolClient | undefined, name: unknown, uom: unknown, categoryId: unknown) {
  if (!/\bmilk\b/i.test(String(name ?? '')) || !isLitre(uom)) return false;
  return !!(await one(`SELECT 1 FROM item_categories WHERE id=$1 AND route='DIRECT'`, [categoryId], db));
}
export const isLitre = (uom: unknown) => /^(l|lt|ltr|ltrs|litre|litres|liter|liters)$/i.test(String(uom ?? ''));

export const ADD_STAFF_IN_USERS = 'New staff are added under Users, roles & access, which creates their employee record';

/** The list offered on the employee form */
const DESIGNATIONS = ['Ops Head', 'SCM Manager', 'Supervisor', 'Site Manager', 'Warehouse Executive', 'Senior Barista', 'Barista', 'Barista (Reliever)', 'Helper'];

const ACTIVE: MasterField = { column: 'active', label: 'Active', type: 'bool', note: 'Blank = Yes on new records', example: 'Yes' };

export const MASTERS: MasterDef[] = [
  {
    key: 'regions', label: 'Regions', table: 'regions', manage: '/masters/regions',
    module: 'regions', needs: [],
    fields: [
      { column: 'name', label: 'Name', key: true, required: true, example: 'North' },
      { column: 'code', label: 'Code', example: 'N' },
      ACTIVE,
    ],
  },
  {
    key: 'payment-terms', label: 'Payment terms', table: 'payment_terms', manage: '/masters/payment-terms',
    module: 'payment_terms', needs: [],
    fields: [
      { column: 'name', label: 'Name', key: true, required: true, example: ['Net 30', 'Net 60'] },
      { column: 'days', label: 'Days', type: 'int', required: true, example: ['30', '60'] },
      { column: 'notes', label: 'Notes', example: ['', 'Large corporate customers'] },
      ACTIVE,
    ],
  },
  {
    key: 'customers', label: 'Customers', table: 'clients', manage: '/masters/customers',
    module: 'customers', needs: ['Regions', 'Payment terms'],
    fields: [
      { column: 'code', label: 'Code', key: true, required: true, example: 'CL100' },
      { column: 'name', label: 'Customer Name', required: true, example: 'Acme Foods Pvt Ltd' },
      { column: 'region_id', label: 'Region', ref: REGION, example: 'North' },
      { column: 'gstin', label: 'GSTIN', example: '07AAACA1234A1Z5' },
      { column: 'contact_person', label: 'Contact Person', example: 'Priya Sharma' },
      { column: 'phone', label: 'Phone', example: '9810012345' },
      { column: 'email', label: 'Email', type: 'email', example: 'accounts@acme.example' },
      { column: 'billing_address', label: 'Billing Address', example: '12 Ring Road, New Delhi' },
      { column: 'payment_term_id', label: 'Payment Term', ref: PAYMENT_TERM, example: 'Net 30' },
      { column: 'payment_terms_days', label: 'Payment Terms Days', type: 'int', note: 'Used only when there is no Payment Term', example: '' },
      { column: 'credit_limit', label: 'Credit Limit', type: 'number', example: '500000' },
      ACTIVE,
    ],
  },
  {
    key: 'sites', label: 'Sites', table: 'sites', manage: '/masters/sites', siteColumn: 'id',
    module: 'sites', needs: ['Customers', 'Regions'],
    fields: [
      { column: 'code', label: 'Code', key: true, required: true, example: 'ST900' },
      { column: 'name', label: 'Site Name', required: true, example: 'Acme HQ Cafeteria' },
      { column: 'client_id', label: 'Customer Code', required: true, ref: CLIENT, example: 'CL100' },
      { column: 'region_id', label: 'Region', required: true, ref: REGION, example: 'North' },
      { column: 'city', label: 'City', example: 'New Delhi' },
      { column: 'address', label: 'Address', example: '12 Ring Road' },
      { column: 'contact_phone', label: 'Contact Phone', example: '9810012345' },
      { column: 'opening_time', label: 'Opening Time', note: 'HH:MM', example: '08:00' },
      ACTIVE,
    ],
  },
  {
    key: 'warehouses', label: 'Warehouses', table: 'warehouses', manage: '/masters/warehouses',
    module: 'warehouses', needs: ['Regions'],
    fields: [
      { column: 'code', label: 'Code', key: true, required: true, example: 'WH9' },
      { column: 'name', label: 'Name', required: true, example: 'Delhi Central Warehouse' },
      { column: 'region_id', label: 'Region', ref: REGION, example: 'North' },
      { column: 'address', label: 'Address', example: 'Okhla Phase 2, New Delhi' },
      ACTIVE,
    ],
  },
  {
    key: 'goods-types', label: 'Goods types', table: 'goods_types', manage: '/masters/goods-types', module: 'items', needs: [],
    fields: [
      { column: 'code', label: 'Code', key: true, required: true, example: 'SUPPLY' },
      { column: 'name', label: 'Name', required: true, example: 'Supply goods' },
      ACTIVE,
    ],
  },
  {
    key: 'units', label: 'Units', table: 'units', manage: '/masters/units', module: 'items', needs: [],
    fields: [
      { column: 'code', label: 'Code', key: true, required: true, note: 'Milk products need LTR', example: ['KG', 'LTR'] },
      { column: 'name', label: 'Name', required: true, example: ['Kilogram', 'Litre'] },
      ACTIVE,
    ],
  },
  {
    key: 'item-categories', label: 'Item categories', table: 'item_categories', manage: '/masters/item-categories', module: 'items', needs: [],
    fields: [
      { column: 'name', label: 'Name', key: true, required: true, example: ['Coffee & Tea', 'Dairy'] },
      { column: 'route', label: 'Supply Route', type: 'enum', required: true, options: ['WAREHOUSE', 'DIRECT'],
        note: 'WAREHOUSE = sent from the warehouse on a DC. DIRECT = the vendor delivers to the site (milk)', example: ['WAREHOUSE', 'DIRECT'] },
      ACTIVE,
    ],
  },
  {
    key: 'items', label: 'Items', note: 'Milk products are added here too: set Milk Product to Yes and Unit to LTR', table: 'items', manage: '/masters/items',
    module: 'items', needs: ['Goods types', 'Units', 'Item categories'],
    fields: [
      { column: 'code', label: 'Code', key: true, required: true, example: ['COCOA', 'MILK-FC'] },
      { column: 'name', label: 'Name', required: true, example: ['Cocoa Powder', 'Milk Full Cream'] },
      { column: 'category', label: 'Goods Type', required: true, ref: GOODS_TYPE, example: 'SUPPLY' },
      { column: 'category_id', label: 'Category', required: true, ref: ITEM_CATEGORY, note: 'Sets the supply route. Milk needs one that is direct from the vendor', example: ['Coffee & Tea', 'Dairy'] },
      { column: 'uom', label: 'Unit', required: true, ref: UNIT, note: 'LTR for milk products', example: ['KG', 'LTR'] },
      { column: 'hsn_code', label: 'HSN Code', example: ['1805', '0401'] },
      { column: 'gst_rate', label: 'GST Percent', type: 'number', max: 100, example: ['18', '0'] },
      { column: 'mrp', label: 'MRP', type: 'number', example: '' },
      { column: 'min_order_qty', label: 'Min Order Qty', type: 'number', example: ['5', '10'] },
      { column: 'reorder_level', label: 'Site Reorder Level', type: 'number', example: ['2', '10'] },
      { column: 'wh_reorder_level', label: 'Warehouse Reorder Level', type: 'number', example: ['20', '0'] },
      { column: 'std_purchase_rate', label: 'Standard Buy Rate', type: 'number', example: ['420', '62'] },
      { column: 'std_sale_rate', label: 'Standard Sell Rate', type: 'number', example: ['510', '68'] },
      { column: 'shelf_life_days', label: 'Shelf Life Days', type: 'int', example: ['180', '2'] },
      { column: 'is_milk', label: 'Milk Product', type: 'bool',
        note: 'Yes lists it on New milk indent, in stock or not. Blank on a new item = Yes if it is clearly milk', example: ['No', 'Yes'] },
      ACTIVE,
    ],
    check: async (v, found, db) => {
      // a new item that is clearly milk goes on the milk indent page even if the column is left blank
      if (!found && v.is_milk === undefined) v.is_milk = await looksLikeMilk(db, v.name, v.uom, v.category_id);
      return (v.is_milk ?? found?.is_milk) && !isLitre(v.uom ?? found?.uom) ? 'A milk product must use litres (LTR) as its unit' : undefined;
    },
  },
  {
    key: 'vendors', label: 'Vendors', note: 'Products Supplied and Sites Served limit what can be ordered from the vendor, and for which sites', table: 'vendors', manage: '/masters/vendors',
    module: 'vendors', needs: ['Items', 'Sites'],
    fields: [
      { column: 'code', label: 'Code', key: true, required: true, example: ['V900', 'V901'] },
      { column: 'name', label: 'Name', required: true, example: ['Sharma Traders', 'Sunrise Dairy'] },
      { column: 'vendor_type', label: 'Vendor Type', type: 'enum', options: ['REGULAR', 'LOCAL_MARKET'], example: 'REGULAR' },
      { column: 'gstin', label: 'GSTIN', example: ['07AAACS1234A1Z5', ''] },
      { column: 'contact_person', label: 'Contact Person', example: ['Ravi Sharma', 'Meena Rao'] },
      { column: 'phone', label: 'Phone', example: ['9810054321', '9810098765'] },
      { column: 'email', label: 'Email', type: 'email', example: ['sales@sharma.example', 'orders@sunrise.example'] },
      { column: 'address', label: 'Address', example: ['Azadpur Mandi, Delhi', 'Dairy Road, Delhi'] },
      { column: 'payment_terms_days', label: 'Payment Terms Days', type: 'int', example: ['30', '15'] },
      { column: 'payment_terms_text', label: 'Payment Terms Text', example: ['50% advance, balance in 30 days', ''] },
      { column: 'lead_time_days', label: 'Lead Time Days', type: 'int', example: ['2', '1'] },
      { column: 'item_ids', label: 'Products Supplied', ref: ITEM, list: { table: 'vendor_items', own: 'vendor_id', other: 'item_id' },
        note: 'Replaces the vendor\'s current list. ANY clears it, so every product is allowed', example: ['COCOA', 'MILK-FC'] },
      { column: 'site_ids', label: 'Sites Served', ref: SITE, list: { table: 'vendor_sites', own: 'vendor_id', other: 'site_id' },
        note: 'Replaces the vendor\'s current list. ANY clears it, so every site is allowed', example: ['', 'ST900'] },
      { column: 'bank_details', label: 'Bank Details', example: ['HDFC 00112233 IFSC HDFC0000123', ''] },
      ACTIVE,
    ],
  },
  {
    key: 'vendor-products', label: 'Vendor products', note: 'Adds to a vendor\'s list, one product per row', table: 'vendor_items', manage: '/masters/vendors', pk: ['vendor_id', 'item_id'],
    module: 'vendors', needs: ['Vendors', 'Items'],
    fields: [
      { column: 'vendor_id', label: 'Vendor Code', key: true, required: true, ref: VENDOR, example: ['V900', 'V901'] },
      { column: 'item_id', label: 'Item Code', key: true, required: true, ref: ITEM, example: ['COCOA', 'MILK-FC'] },
    ],
  },
  {
    key: 'vendor-rates', label: 'Vendor rates (buy)', table: 'vendor_item_rates', manage: '/masters/vendor-rates',
    module: 'vendor_rates', needs: ['Vendors', 'Items'],
    fields: [
      { column: 'vendor_id', label: 'Vendor Code', key: true, required: true, ref: VENDOR, example: ['V900', 'V901'] },
      { column: 'item_id', label: 'Item Code', key: true, required: true, ref: ITEM, example: ['COCOA', 'MILK-FC'] },
      { column: 'effective_from', label: 'Effective From', key: true, type: 'date', todayIfBlank: true, example: '01-04-2026' },
      { column: 'rate', label: 'Rate', type: 'number', required: true, note: 'Per unit, so per litre for milk', example: ['415.50', '61'] },
      { column: 'min_order_qty', label: 'Vendor MOQ', type: 'number', example: ['10', ''] },
    ],
  },
  {
    key: 'customer-rates', label: 'Customer rates (sell)', table: 'client_item_rates', manage: '/masters/customer-rates',
    module: 'customer_rates', needs: ['Customers', 'Items'],
    fields: [
      { column: 'client_id', label: 'Customer Code', key: true, required: true, ref: CLIENT, example: 'CL100' },
      { column: 'item_id', label: 'Item Code', key: true, required: true, ref: ITEM, example: 'COCOA' },
      { column: 'effective_from', label: 'Effective From', key: true, type: 'date', todayIfBlank: true, example: '01-04-2026' },
      { column: 'rate', label: 'Sell Rate', type: 'number', required: true, example: '505' },
    ],
  },
  {
    key: 'employees', label: 'Employees', table: 'employees', manage: '/masters/employees',
    module: 'employees', needs: [], noCreate: ADD_STAFF_IN_USERS,
    note: 'Updates existing employees only. Add new staff under Users, roles & access',
    fields: [
      { column: 'code', label: 'Employee Code', key: true, required: true, note: 'An existing employee', example: ['EMP9000', 'EMP9001'] },
      { column: 'name', label: 'Name', required: true, example: ['Sunita Verma', 'Anil Kumar'] },
      { column: 'designation', label: 'Designation', suggest: DESIGNATIONS, example: ['Supervisor', 'Barista'] },
      { column: 'phone', label: 'Phone', example: ['9810067891', '9810067890'] },
      { column: 'email', label: 'Email', type: 'email', example: ['', 'anil@freshmakers.example'] },
      { column: 'joining_date', label: 'Joining Date', type: 'date', example: '15-06-2026' },
      { column: 'monthly_salary', label: 'Monthly Salary', type: 'number', example: ['32000', '18000'] },
      { column: 'room_rent', label: 'Room Rent', type: 'number', example: ['0', '3000'] },
      { column: 'reports_to', label: 'Reports To', ref: EMPLOYEE, note: 'Employee code of their supervisor', example: ['', 'EMP9000'] },
      ACTIVE,
    ],
  },
  {
    key: 'deployments', label: 'Deployments', table: 'deployments', manage: '/employees?tab=deployments', siteColumn: 'site_id',
    module: 'deployments', needs: ['Employees', 'Sites'],
    fields: [
      { column: 'employee_id', label: 'Employee Code', key: true, required: true, ref: EMPLOYEE, example: 'EMP9001' },
      { column: 'site_id', label: 'Site Code', key: true, required: true, ref: SITE, example: 'ST900' },
      { column: 'from_date', label: 'From Date', key: true, type: 'date', todayIfBlank: true, example: '01-07-2026' },
      { column: 'to_date', label: 'To Date', type: 'date', note: 'Blank = still deployed', example: '' },
      { column: 'shift', label: 'Shift', suggest: ['MORNING', 'EVENING', 'NIGHT', 'GENERAL'], note: 'Blank = GENERAL', example: 'GENERAL' },
      { column: 'notes', label: 'Notes', example: '' },
    ],
    check: async (v, found, db) => {
      const from = String(v.from_date ?? found?.from_date);
      const to = v.to_date !== undefined ? String(v.to_date) : found?.to_date ? String(found.to_date) : null;
      if (to && to < from) return 'To Date is before From Date';
      const clash = await db.query(
        `SELECT 1 FROM deployments WHERE employee_id=$1 AND site_id=$2 AND id IS DISTINCT FROM $3
           AND from_date <= COALESCE($5::date, 'infinity') AND COALESCE(to_date, 'infinity') >= $4::date LIMIT 1`,
        [v.employee_id, v.site_id, found?.id ?? null, from, to]);
      return clash.rowCount ? 'Overlaps another deployment of this employee at this site' : undefined;
    },
  },
  {
    key: 'site-levels', label: 'Site reorder levels', table: 'site_item_settings', manage: '/masters/site-levels',
    pk: ['site_id', 'item_id'], siteColumn: 'site_id',
    module: 'site_levels', needs: ['Sites', 'Items'],
    fields: [
      { column: 'site_id', label: 'Site Code', key: true, required: true, ref: SITE, example: 'ST900' },
      { column: 'item_id', label: 'Item Code', key: true, required: true, ref: ITEM, example: 'COCOA' },
      { column: 'reorder_level', label: 'Reorder Level', type: 'number', example: '3' },
      { column: 'max_level', label: 'Max Level', type: 'number', example: '10' },
    ],
  },
];

/** Example rows for a template: as many as the field with the most examples */
export function exampleRows(def: MasterDef) {
  const n = Math.max(...def.fields.map((f) => (Array.isArray(f.example) ? f.example.length : 1)));
  return Array.from({ length: n }, (_, i) => (f: MasterField) => (Array.isArray(f.example) ? f.example[i] ?? '' : f.example));
}

/** The format note shown under each column heading in a template */
export function describeField(f: MasterField) {
  const need = f.key && !f.todayIfBlank ? 'Required, identifies the record' : f.required ? 'Required for new records' : f.todayIfBlank ? 'Blank = today' : 'Optional';
  const format =
    f.list ? `existing ${f.ref!.noun} codes with ; between them`
    : f.ref ? `existing ${f.ref.noun} ${f.ref.match.join(' or ')}`
    : f.type === 'enum' ? f.options!.join(' / ')
    : f.type === 'bool' ? 'Yes / No'
    : f.type === 'date' ? 'DD-MM-YYYY'
    : f.type === 'int' ? 'whole number'
    : f.type === 'number' ? 'number'
    : f.suggest ? f.suggest.join(' / ')
    : '';
  return `${need}${format && `: ${format}`}${f.note ? `. ${f.note}` : ''}`;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function parseDate(s: string): string | undefined {
  let y: number, m: number, d: number;
  let p: RegExpMatchArray | null;
  if ((p = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) [y, m, d] = [+p[1], +p[2], +p[3]];
  else if ((p = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/))) [d, m, y] = [+p[1], +p[2], +p[3]];
  else if ((p = s.match(/^(\d{1,2})[-/ ]([a-z]{3,9})[-/ ](\d{4}|\d{2})$/i))) [d, m, y] = [+p[1], MONTHS.indexOf(p[2].slice(0, 3).toLowerCase()) + 1, +p[3]];
  else return undefined;
  if (y < 100) y += 2000;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return undefined;
  return t.toISOString().slice(0, 10);
}

type Parsed = { value: unknown } | { error: string };

/** Converts a non-blank cell for every field type except references */
export function parseCell(f: MasterField, raw: string): Parsed {
  switch (f.type) {
    case 'int':
    case 'number': {
      const n = Number(raw.replace(/[₹,\s]/g, ''));
      if (!Number.isFinite(n)) return { error: `"${raw}" is not a number` };
      if (f.type === 'int' && !Number.isInteger(n)) return { error: `"${raw}" must be a whole number` };
      if (n < 0) return { error: 'cannot be negative' };
      if (f.max !== undefined && n > f.max) return { error: `cannot be more than ${f.max}` };
      return { value: n };
    }
    case 'date': {
      const value = parseDate(raw);
      return value ? { value } : { error: `"${raw}" is not a valid date (use DD-MM-YYYY)` };
    }
    case 'bool': {
      const v = raw.toLowerCase();
      if (['yes', 'y', 'true', '1', 'active'].includes(v)) return { value: true };
      if (['no', 'n', 'false', '0', 'inactive'].includes(v)) return { value: false };
      return { error: `"${raw}" must be Yes or No` };
    }
    case 'enum': {
      const v = raw.toUpperCase().replace(/\s+/g, '_');
      return f.options!.includes(v) ? { value: v } : { error: `"${raw}" must be one of ${f.options!.join(', ')}` };
    }
    case 'email':
      return /^[^@\s]+@[^@\s]+$/.test(raw) ? { value: raw } : { error: `"${raw}" is not a valid email` };
    default: {
      if (/^\d(\.\d+)?E\+\d+$/i.test(raw)) return { error: `"${raw}" was changed to scientific notation by Excel. Format the column as Text and re-enter it` };
      const usual = f.suggest?.find((s) => s.toLowerCase() === raw.toLowerCase());
      if (usual) return { value: usual };
      return { value: raw.replace(/^'(?=[=@+\-])/, '') };
    }
  }
}

/** Stops spreadsheet apps running exported text as a formula; parseCell removes the guard on re-import */
export const guardFormula = (s: string) => (/^[=@]|^[+-](?![\d\s-]*$)/.test(s) ? `'${s}` : s);
