-- Photos taken while entering a GRN (vendor bill, delivered goods). Safe to run repeatedly.
CREATE TABLE IF NOT EXISTS grn_photos (
  id SERIAL PRIMARY KEY,
  site_receipt_id INT REFERENCES site_receipts(id) ON DELETE CASCADE,
  grn_id INT REFERENCES grns(id) ON DELETE CASCADE,
  dispatch_id INT REFERENCES dispatches(id) ON DELETE CASCADE,
  size_bytes INT NOT NULL,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT grn_photos_one_parent CHECK (num_nonnulls(site_receipt_id, grn_id, dispatch_id) = 1)
);
CREATE INDEX IF NOT EXISTS idx_grn_photos_site_receipt ON grn_photos(site_receipt_id);
CREATE INDEX IF NOT EXISTS idx_grn_photos_grn ON grn_photos(grn_id);
CREATE INDEX IF NOT EXISTS idx_grn_photos_dispatch ON grn_photos(dispatch_id);

-- the picture itself is kept apart, so lists stay quick and the audit log does not store a second copy of it
CREATE TABLE IF NOT EXISTS grn_photo_data (
  photo_id INT PRIMARY KEY REFERENCES grn_photos(id) ON DELETE CASCADE,
  data BYTEA NOT NULL
);
