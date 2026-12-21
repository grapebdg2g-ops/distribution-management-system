-- =============================================================================
-- Phase 5 Step 6d (docs/PHASE5_STEP6D_PLAN.md §13; owner approval of 21-12-2026): a salary payment and a whole-sheet
-- reversal serialize in the database. Forward-only and additive: no existing row is changed, and no function or
-- trigger of 20261220000900 / 20261220001000 / 20261220001100 is replaced.
--
-- Before this migration the payment guard (dms_guard_salary_payment) locked only the sheet line, and the sheet
-- reversal guard locks only the sheet row and looks for payments. A payment inserted while a sheet reversal was
-- still uncommitted read the sheet as POSTED and could commit beside it: a payment on a reversed sheet.
--
-- Now every payment insert first takes its sheet row FOR SHARE. A sheet reversal takes the same row FOR UPDATE, so
-- whichever comes second waits for the first to finish and then sees it: a payment after a committed reversal reads
-- the sheet as REVERSED and is refused; a reversal after a committed payment finds the payment (P3 / C2) and is
-- refused. Two payments on one sheet still run side by side (FOR SHARE does not conflict with FOR SHARE).
--
-- BEFORE triggers on one table fire in name order: "salary_payments_a_sheet_lock" fires before
-- "salary_payments_guard", so the sheet is locked before the line, the order the application uses.
-- =============================================================================

CREATE OR REPLACE FUNCTION dms_lock_salary_payment_sheet() RETURNS trigger AS $$
DECLARE v_sheet TEXT; v_status TEXT;
BEGIN
  SELECT "sheetId" INTO v_sheet FROM "salary_sheet_lines" WHERE "id" = NEW."sheetLineId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: salary is paid only on a line of a posted salary sheet' USING ERRCODE = 'check_violation';
  END IF;
  -- Waits for an uncommitted sheet reversal; the row read here is the latest committed one.
  SELECT "status"::text INTO v_status FROM "salary_sheets" WHERE "id" = v_sheet FOR SHARE;
  IF NOT FOUND OR v_status <> 'POSTED' THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: salary is paid only on a line of a posted salary sheet' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "salary_payments_a_sheet_lock" BEFORE INSERT ON "salary_payments"
  FOR EACH ROW EXECUTE FUNCTION dms_lock_salary_payment_sheet();
