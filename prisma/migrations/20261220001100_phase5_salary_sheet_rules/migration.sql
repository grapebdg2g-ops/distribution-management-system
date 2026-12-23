-- =============================================================================
-- Phase 5 Step 6c (docs/PHASE5_STEP6C_PLAN.md §4, §8; owner decision OD-1 of 20-12-2026): S10b extends to the
-- whole-sheet reversal. Forward-only and additive: no existing row is changed, and no function or trigger of
-- 20261220000900 / 20261220001000 is replaced.
--
--   * A user whose login is linked (users.employeeId) to an employee with a line on the sheet may not reverse that
--     sheet — directly, or by recording the reversal of an approved request (salary_sheet_reversals."createdById").
--   * The same user may not approve that sheet's SALARY_SHEET_REVERSAL request (approval_requests."decidedById").
--     Requesting and rejecting stay as they are. O1 is unchanged for every user without a line on the sheet.
--
-- Messages name no amount or employee.
-- =============================================================================

-- True when the user's linked employee has a line on the sheet (S10b / OD-1).
CREATE OR REPLACE FUNCTION dms_salary_user_on_sheet(p_user TEXT, p_sheet TEXT) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM "salary_sheet_lines" l
     WHERE l."sheetId" = p_sheet AND l."employeeId" = dms_employee_of_user(p_user))
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION dms_guard_salary_sheet_reversal_own_line() RETURNS trigger AS $$
BEGIN
  IF dms_salary_user_on_sheet(NEW."createdById", NEW."sheetId") THEN
    RAISE EXCEPTION 'DMS_SALARY_OWN_LINE: a user cannot reverse a salary sheet that contains their own salary; another user must'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "salary_sheet_reversals_own_line" BEFORE INSERT ON "salary_sheet_reversals"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_salary_sheet_reversal_own_line();

CREATE OR REPLACE FUNCTION dms_guard_salary_sheet_reversal_decision() RETURNS trigger AS $$
BEGIN
  IF dms_salary_user_on_sheet(NEW."decidedById", NEW."entityId") THEN
    RAISE EXCEPTION 'DMS_SALARY_OWN_LINE: a user cannot approve the reversal of a salary sheet that contains their own salary'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "approval_requests_salary_sheet_reversal_own_line" BEFORE UPDATE ON "approval_requests"
  FOR EACH ROW
  WHEN (NEW."type" = 'SALARY_SHEET_REVERSAL' AND OLD."status" = 'PENDING' AND NEW."status" = 'APPROVED')
  EXECUTE FUNCTION dms_guard_salary_sheet_reversal_decision();
