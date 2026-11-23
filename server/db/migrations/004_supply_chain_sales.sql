-- Item masters, indent routes, delivery challan and transfer approvals, site GRN for direct supply,
-- warehouse executive role, employee pay and reporting, payment terms and manual invoices.
-- Safe to run repeatedly.

-- ---------- Goods types (was a fixed list) ----------
CREATE TABLE IF NOT EXISTS goods_types (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE,
  active BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO goods_types(code, name) VALUES ('SUPPLY', 'Supply goods'), ('MRP', 'MRP goods'), ('STORE', 'Store purchase')
ON CONFLICT DO NOTHING;
ALTER TABLE items ALTER COLUMN category TYPE TEXT USING category::text;
DROP TYPE IF EXISTS item_category;
INSERT INTO goods_types(code, name) SELECT DISTINCT category, category FROM items WHERE category NOT IN (SELECT code FROM goods_types)
ON CONFLICT DO NOTHING;

-- ---------- Units ----------
CREATE TABLE IF NOT EXISTS units (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO units(code, name) VALUES ('KG', 'Kilogram'), ('GM', 'Gram'), ('LTR', 'Litre'), ('ML', 'Millilitre'),
  ('PCS', 'Pieces'), ('BOX', 'Box'), ('PACK', 'Pack'), ('BUNCH', 'Bunch')
ON CONFLICT DO NOTHING;
INSERT INTO units(code, name) SELECT DISTINCT uom, uom FROM items WHERE uom NOT IN (SELECT code FROM units) ON CONFLICT DO NOTHING;

-- ---------- Item categories, each with a supply route ----------
-- WAREHOUSE: indent -> Ops Head -> warehouse DC -> SCM Manager approves DC -> site GRN
-- DIRECT (e.g. milk): indent -> Ops Head -> SCM Manager -> vendor delivers -> site GRN
CREATE TABLE IF NOT EXISTS item_categories (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  route TEXT NOT NULL DEFAULT 'WAREHOUSE' CHECK (route IN ('WAREHOUSE', 'DIRECT')),
  active BOOLEAN NOT NULL DEFAULT TRUE
);
ALTER TABLE items ADD COLUMN IF NOT EXISTS category_id INT REFERENCES item_categories(id);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM items WHERE category_id IS NULL) THEN
    INSERT INTO item_categories(name, route) VALUES ('Dairy', 'DIRECT'), ('General', 'WAREHOUSE') ON CONFLICT DO NOTHING;
    UPDATE items SET category_id = (SELECT id FROM item_categories WHERE name = 'Dairy') WHERE category_id IS NULL AND name ILIKE '%milk%';
    UPDATE items SET category_id = (SELECT id FROM item_categories WHERE name = 'General') WHERE category_id IS NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'items_category_fkey') THEN
    ALTER TABLE items ADD CONSTRAINT items_category_fkey FOREIGN KEY (category) REFERENCES goods_types(code) ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'items_uom_fkey') THEN
    ALTER TABLE items ADD CONSTRAINT items_uom_fkey FOREIGN KEY (uom) REFERENCES units(code) ON UPDATE CASCADE;
  END IF;
  -- no two items with the same name (ignoring case); skipped with a notice if duplicates already exist
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'items_name_unique') THEN
    IF EXISTS (SELECT 1 FROM items GROUP BY lower(trim(name)) HAVING COUNT(*) > 1) THEN
      RAISE NOTICE 'Duplicate item names exist; rename them, then run the migration again to enforce unique names';
    ELSE
      CREATE UNIQUE INDEX items_name_unique ON items (lower(trim(name)));
    END IF;
  END IF;
END $$;

-- ---------- Roles ----------
INSERT INTO roles(code, name, scope, built_in) VALUES ('WAREHOUSE_EXEC', 'Warehouse Executive', 'ALL', TRUE) ON CONFLICT DO NOTHING;
UPDATE roles SET name = 'SCM Manager' WHERE code = 'SCM' AND name = 'Supply Chain';

-- ---------- Indents: route, and the new default approval chain ----------
ALTER TABLE indents ADD COLUMN IF NOT EXISTS route TEXT NOT NULL DEFAULT 'WAREHOUSE';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'indents_route_check') THEN
    ALTER TABLE indents ADD CONSTRAINT indents_route_check CHECK (route IN ('WAREHOUSE', 'DIRECT'));
  END IF;
END $$;
-- supervisor raises, Ops Head approves (only replaces the old default, never an admin's own choice)
UPDATE app_settings SET value = '["OPS_HEAD"]'
WHERE key = 'indent_approval_chain' AND value = '["MANAGER","SUPERVISOR","OPS_HEAD","CBO"]'::jsonb;

-- ---------- Site GRN for direct-from-vendor supply ----------
CREATE TABLE IF NOT EXISTS site_receipts (
  id SERIAL PRIMARY KEY,
  receipt_no TEXT NOT NULL UNIQUE,
  receipt_date DATE NOT NULL DEFAULT CURRENT_DATE,
  indent_id INT NOT NULL REFERENCES indents(id),
  site_id INT NOT NULL REFERENCES sites(id),
  vendor_id INT NOT NULL REFERENCES vendors(id),
  bill_no TEXT,
  notes TEXT,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS site_receipt_lines (
  id SERIAL PRIMARY KEY,
  receipt_id INT NOT NULL REFERENCES site_receipts(id) ON DELETE CASCADE,
  indent_line_id INT REFERENCES indent_lines(id),
  item_id INT NOT NULL REFERENCES items(id),
  qty NUMERIC(12,3) NOT NULL CHECK (qty > 0),
  rate NUMERIC(12,2) NOT NULL CHECK (rate >= 0)
);
ALTER TABLE vendor_bills ADD COLUMN IF NOT EXISTS site_receipt_id INT REFERENCES site_receipts(id);

-- ---------- Delivery challans need SCM approval before stock leaves ----------
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS approved_by INT REFERENCES users(id);
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS reject_reason TEXT;

-- ---------- Transfers are submitted, then approved ----------
ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'APPROVED';
ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS approved_by INT REFERENCES users(id);
ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS reject_reason TEXT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_transfers_status_check') THEN
    ALTER TABLE stock_transfers ADD CONSTRAINT stock_transfers_status_check CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED'));
  END IF;
END $$;

-- ---------- Employees: monthly salary, room rent allowance, reporting line ----------
ALTER TABLE employees ADD COLUMN IF NOT EXISTS monthly_salary NUMERIC(12,2);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS room_rent NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS reports_to INT REFERENCES employees(id);
UPDATE employees SET monthly_salary = daily_wage * 30 WHERE monthly_salary IS NULL AND daily_wage IS NOT NULL;

-- ---------- Sales: payment terms and manual invoices ----------
CREATE TABLE IF NOT EXISTS payment_terms (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  days INT NOT NULL DEFAULT 30 CHECK (days >= 0),
  notes TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO payment_terms(name, days) VALUES ('Immediate', 0), ('Net 15', 15), ('Net 30', 30), ('Net 45', 45) ON CONFLICT DO NOTHING;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS payment_term_id INT REFERENCES payment_terms(id);
ALTER TABLE client_invoice_lines ALTER COLUMN item_id DROP NOT NULL;
ALTER TABLE client_invoice_lines ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE client_invoice_lines ADD COLUMN IF NOT EXISTS gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE client_invoices ADD COLUMN IF NOT EXISTS created_by INT REFERENCES users(id);
