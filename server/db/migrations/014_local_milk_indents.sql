-- Milk bought locally is now an approved milk indent for Local Vendor, received on the ordinary site GRN. Safe to run repeatedly.
-- Local indents raised before this move to Milk indents, or to Indents when they hold anything other than milk.
SELECT set_config('app.audit_off', 'on', TRUE);

UPDATE indents i SET
  kind = CASE WHEN EXISTS (SELECT 1 FROM indent_lines l JOIN items it ON it.id=l.item_id WHERE l.indent_id=i.id AND NOT it.is_milk) THEN 'GENERAL' ELSE 'MILK' END,
  vendor_id = (SELECT id FROM vendors WHERE lower(name) = 'local vendor' ORDER BY active DESC, id LIMIT 1)
WHERE i.kind = 'LOCAL';
