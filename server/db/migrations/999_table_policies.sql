-- Runs after every other migration, so tables added by any migration get the same treatment:
-- change auditing, row level security, and no access through Supabase's public web API. Safe to run repeatedly.

DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP TRIGGER IF EXISTS fm_audit ON %I', t);
    IF t NOT IN ('audit_log', 'doc_sequences', 'stock_ledger', 'login_attempts', 'grn_photo_data', 'problem_log') THEN
      EXECUTE format('CREATE TRIGGER fm_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION fm_audit()', t);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
  END IF;
END $$;
