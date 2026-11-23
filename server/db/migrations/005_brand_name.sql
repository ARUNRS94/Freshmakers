-- The app is now "Fresh Maker". Renames the company shown on documents only if it is still the old default,
-- so a name an admin has typed in is kept. Safe to run repeatedly.
UPDATE app_settings SET value = jsonb_set(value, '{name}', '"Fresh Maker"')
WHERE key = 'company' AND value->>'name' = 'Freshmakers';
