-- Phase 6 Step 1 (OD-42): every database function gets a fixed search path in which temporary tables come last.
-- Without it PostgreSQL looks for an unqualified table name among the session's temporary tables first, so a
-- temporary table with the name of a real one could mislead a guard. No rule and no row changes.
-- The rights of the application's role are not set here: they depend on the role's name (npm run db:grant).
DO $$
DECLARE f RECORD;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.prokind = 'f'
              AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', f.sig);
  END LOOP;
END $$;
