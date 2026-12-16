-- Phase 4 Step 10 (plan §M9): reliable times for the db:verify check "nothing dated on or before a
-- lock date was recorded after that lock was set".
--
-- Prisma fills "createdAt" from the application server's clock, and the lock time was stamped with
-- now() (the start of the locking transaction). Neither can be compared safely: the clocks may differ,
-- and a lock that waited for a posting in flight carried a time from before that posting. From here on
-- the database stamps both with its own clock at the moment of writing:
--   * a journal entry or stock movement, after the period-lock check has read the financial year
--     (that check holds the year's row, so a lock cannot commit in between);
--   * a lock date change, once the update holds the year's row (so after any posting in flight).
-- Existing rows keep their times. Nothing else changes.

CREATE OR REPLACE FUNCTION dms_stamp_created_at() RETURNS trigger AS $$
BEGIN
  NEW."createdAt" := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- Trigger names sort after "je_check_period_lock" / "sm_check_period_lock", so they run after them.
CREATE TRIGGER "je_stamp_created_at" BEFORE INSERT ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION dms_stamp_created_at();
CREATE TRIGGER "sm_stamp_created_at" BEFORE INSERT ON "stock_movements"
  FOR EACH ROW EXECUTE FUNCTION dms_stamp_created_at();

-- Runs after "fy_guard" (names sort that way), which has already accepted or refused the change.
CREATE OR REPLACE FUNCTION dms_stamp_lock_time() RETURNS trigger AS $$
BEGIN
  IF NEW."lockedThrough" IS DISTINCT FROM OLD."lockedThrough" THEN
    NEW."lockedAt" := clock_timestamp();
  ELSIF NEW."lockedAt" IS DISTINCT FROM OLD."lockedAt" THEN
    RAISE EXCEPTION 'DMS_FY_PROTECTED: the lock time is set by the database when the lock date changes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "fy_stamp_lock_time" BEFORE UPDATE ON "financial_years"
  FOR EACH ROW EXECUTE FUNCTION dms_stamp_lock_time();
