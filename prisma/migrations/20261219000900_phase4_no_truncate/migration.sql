-- Phase 4 Step 11 (security scan): TRUNCATE is refused on every table whose rows are already protected.
--
-- The row triggers that keep posted records, journals, stock movements, approvals and the audit log
-- unchangeable fire on UPDATE and DELETE, but TRUNCATE empties a table without firing them. The
-- application never truncates a table; this closes that path for anyone with plain SQL access.
-- (Dropping or rebuilding the whole schema, as scripts/restore.sh does inside one transaction, is not
-- affected. Test helpers that wipe the test database switch these triggers off for that statement.)

CREATE OR REPLACE FUNCTION dms_no_truncate() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'DMS_IMMUTABLE: % cannot be truncated; posted records are corrected by reversal', TG_TABLE_NAME
    USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'accounts', 'approval_requests', 'audit_logs', 'chart_of_accounts', 'customers', 'expenses',
    'financial_year_unlocks', 'financial_years', 'import_jobs', 'incomes', 'journal_entries',
    'journal_entry_lines', 'login_history', 'roles', 'sale_items', 'sales', 'sales_payment_allocations',
    'sales_payments', 'sales_return_items', 'sales_returns', 'stock_movements', 'transactions', 'voucher_lines'
  ] LOOP
    EXECUTE format('CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate()', t);
  END LOOP;
END $$;
