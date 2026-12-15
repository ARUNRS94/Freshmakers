-- Milk indents (their own page and approval), milk products, and the products each vendor supplies.
-- Safe to run repeatedly.

-- ---------- Products a vendor supplies (a vendor with none listed is not restricted) ----------
CREATE TABLE IF NOT EXISTS vendor_items (
  vendor_id INT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  item_id INT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  PRIMARY KEY (vendor_id, item_id)
);
CREATE INDEX IF NOT EXISTS vendor_items_item ON vendor_items(item_id);

-- ---------- Indents: GENERAL, or MILK (Ops Head approval only) ----------
ALTER TABLE indents ADD COLUMN IF NOT EXISTS vendor_id INT REFERENCES vendors(id);

-- Existing records are sorted into milk and general once, when the columns first appear,
-- so running this again never overrides a choice made in the item master.
DO $$ BEGIN
  PERFORM set_config('app.audit_off', 'on', TRUE);
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'items' AND column_name = 'is_milk') THEN
    ALTER TABLE items ADD COLUMN is_milk BOOLEAN NOT NULL DEFAULT FALSE;
    UPDATE items i SET is_milk = TRUE FROM item_categories ic
    WHERE ic.id = i.category_id AND ic.route = 'DIRECT' AND i.name ILIKE '%milk%'
      AND i.uom ~* '^(l|lt|ltr|ltrs|litre|litres|liter|liters)$';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'indents' AND column_name = 'kind') THEN
    ALTER TABLE indents ADD COLUMN kind TEXT NOT NULL DEFAULT 'GENERAL' CHECK (kind IN ('GENERAL', 'MILK'));
    UPDATE indents x SET kind = 'MILK'
    WHERE EXISTS (SELECT 1 FROM indent_lines l WHERE l.indent_id = x.id)
      AND NOT EXISTS (SELECT 1 FROM indent_lines l JOIN items i ON i.id = l.item_id WHERE l.indent_id = x.id AND NOT i.is_milk);
  END IF;
  PERFORM set_config('app.audit_off', 'off', TRUE);
END $$;
CREATE INDEX IF NOT EXISTS indents_kind_required ON indents(kind, required_date);
