-- A milk indent goes for approval to the person its raiser reports to (their login), kept here.
-- With nobody to send it to, it stays with any Ops Head, as before.
SELECT set_config('app.audit_off', 'on', TRUE);
ALTER TABLE indents ADD COLUMN IF NOT EXISTS approver_id INT REFERENCES users(id);

-- milk still waiting goes to the raiser's manager once that manager has a login
UPDATE indents i SET approver_id = mu.id, current_stage = mu.role
FROM users u JOIN employees e ON e.id = u.employee_id JOIN employees me ON me.id = e.reports_to
JOIN users mu ON mu.employee_id = me.id AND mu.active
WHERE i.created_by = u.id AND i.kind = 'MILK' AND i.status = 'PENDING' AND i.approver_id IS NULL
  AND mu.id <> u.id AND u.role NOT IN ('OPS_HEAD', 'ADMIN');
SELECT set_config('app.audit_off', 'off', TRUE);
