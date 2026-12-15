-- Owner's decision (15-12-2026): opening imports cannot silently modify posted records.
-- The journal lines and stock movements they post are already immutable (integrity migration).
-- These triggers also freeze the two other records an opening import writes.

-- 1. A customer's or supplier's opening balance (an informational copy of the posted amount) cannot
--    change once it has been posted. The balance itself is always derived from journal lines.
CREATE OR REPLACE FUNCTION dms_guard_party_opening_balance() RETURNS trigger AS $$
BEGIN
  IF OLD."openingBalanceDate" IS NOT NULL
     AND (NEW."openingBalance" IS DISTINCT FROM OLD."openingBalance" OR NEW."openingBalanceDate" IS DISTINCT FROM OLD."openingBalanceDate") THEN
    RAISE EXCEPTION 'DMS_OPENING_BALANCE_POSTED: the opening balance of % was posted on % and cannot be changed; correct it by reversal', TG_TABLE_NAME, OLD."openingBalanceDate"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "customers_opening_balance_guard" BEFORE UPDATE ON "customers"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_party_opening_balance();
CREATE TRIGGER "suppliers_opening_balance_guard" BEFORE UPDATE ON "suppliers"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_party_opening_balance();

-- 2. A committed import (its checked rows, counts and status) is the record of what was posted:
--    it can be neither changed nor deleted.
CREATE OR REPLACE FUNCTION dms_guard_committed_import() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'COMMITTED' THEN
    RAISE EXCEPTION 'DMS_IMPORT_COMMITTED: import % is posted and cannot be changed or deleted', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "import_jobs_committed_guard" BEFORE UPDATE OR DELETE ON "import_jobs"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_committed_import();
