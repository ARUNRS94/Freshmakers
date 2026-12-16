-- Local indents: raised on the Buy locally page, approved at once, and received on a local GRN. Safe to run repeatedly.
SELECT set_config('app.audit_off', 'on', TRUE);

ALTER TABLE indents DROP CONSTRAINT IF EXISTS indents_kind_check;
ALTER TABLE indents ADD CONSTRAINT indents_kind_check CHECK (kind IN ('GENERAL', 'MILK', 'LOCAL'));

ALTER TABLE local_purchases ADD COLUMN IF NOT EXISTS purchase_time TIME(0);

ALTER TABLE grn_photos ADD COLUMN IF NOT EXISTS lp_id INT REFERENCES local_purchases(id) ON DELETE CASCADE;
ALTER TABLE grn_photos DROP CONSTRAINT IF EXISTS grn_photos_one_parent;
ALTER TABLE grn_photos ADD CONSTRAINT grn_photos_one_parent CHECK (num_nonnulls(site_receipt_id, grn_id, dispatch_id, lp_id) = 1);
CREATE INDEX IF NOT EXISTS idx_grn_photos_lp ON grn_photos(lp_id);

-- local purchases are all recorded under one vendor
UPDATE vendors SET name = 'Local Vendor' WHERE id = (SELECT MIN(id) FROM vendors WHERE name = 'Local Market' AND vendor_type = 'LOCAL_MARKET')
  AND NOT EXISTS (SELECT 1 FROM vendors WHERE lower(name) = 'local vendor');
INSERT INTO vendors(code, name, vendor_type, payment_terms_days, lead_time_days)
SELECT 'LOCAL-VENDOR', 'Local Vendor', 'LOCAL_MARKET', 0, 0
WHERE EXISTS (SELECT 1 FROM vendors) AND NOT EXISTS (SELECT 1 FROM vendors WHERE lower(name) = 'local vendor')
ON CONFLICT DO NOTHING;
