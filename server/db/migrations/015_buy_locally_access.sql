-- Buy locally gets its own access, separate from Local purchases. Safe to run repeatedly.
SELECT set_config('app.audit_off', 'on', TRUE);

-- every role, custom ones too, starts with what it could already do: buying locally needed both of these
INSERT INTO role_access(role, module, can_view, can_edit)
SELECT l.role, 'buy_locally', FALSE, l.can_edit AND m.can_edit
FROM role_access l JOIN role_access m ON m.role = l.role AND m.module = 'milk_indents'
WHERE l.module = 'local_purchases' ON CONFLICT (role, module) DO NOTHING;
