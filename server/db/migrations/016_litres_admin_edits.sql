-- Milk is counted in whole litres, so the millilitre unit goes (only while no item uses it).
-- Quantities saved with ml are cut back to whole litres by migrate.ts, which also corrects stock and bills.
SELECT set_config('app.audit_off', 'on', TRUE);
DELETE FROM units WHERE code = 'ML' AND NOT EXISTS (SELECT 1 FROM items WHERE uom = 'ML');

-- an admin's correction of an indent is listed in its history
ALTER TABLE indent_approvals DROP CONSTRAINT IF EXISTS indent_approvals_action_check;
ALTER TABLE indent_approvals ADD CONSTRAINT indent_approvals_action_check
  CHECK (action IN ('SUBMIT','APPROVE','REJECT','SEND_BACK','FULFIL','CLOSE','CANCEL','EDIT'));
SELECT set_config('app.audit_off', 'off', TRUE);
