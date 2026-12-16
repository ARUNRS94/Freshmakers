-- Milk indents and milk reports get their own access, and receipts record the time goods arrived. Safe to run repeatedly.
SELECT set_config('app.audit_off', 'on', TRUE);

-- every role, custom ones too, starts with the milk access it already had through indents and reports
INSERT INTO role_access(role, module, can_view, can_edit)
SELECT role, CASE module WHEN 'indents' THEN 'milk_indents' ELSE 'milk_reports' END, can_view, can_edit
FROM role_access WHERE module IN ('indents', 'reports') ON CONFLICT (role, module) DO NOTHING;

ALTER TABLE site_receipts ADD COLUMN IF NOT EXISTS receipt_time TIME(0);
ALTER TABLE grns ADD COLUMN IF NOT EXISTS grn_time TIME(0);
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS received_time TIME(0);

-- receipts entered on the day itself: the time they were entered is the best record there is
UPDATE site_receipts SET receipt_time = (created_at AT TIME ZONE 'Asia/Kolkata')::time(0)
WHERE receipt_time IS NULL AND receipt_date = (created_at AT TIME ZONE 'Asia/Kolkata')::date;
UPDATE grns SET grn_time = (created_at AT TIME ZONE 'Asia/Kolkata')::time(0)
WHERE grn_time IS NULL AND grn_date = (created_at AT TIME ZONE 'Asia/Kolkata')::date;
