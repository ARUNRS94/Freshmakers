-- Sites a vendor delivers to (a vendor with none listed is not restricted). Safe to run repeatedly.
CREATE TABLE IF NOT EXISTS vendor_sites (
  vendor_id INT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  site_id INT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  PRIMARY KEY (vendor_id, site_id)
);
CREATE INDEX IF NOT EXISTS vendor_sites_site ON vendor_sites(site_id);
