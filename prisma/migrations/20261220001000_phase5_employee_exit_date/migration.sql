-- =============================================================================
-- Phase 5 Step 6b (docs/PHASE5_STEP6_PLAN.md §4.1, §6.3, §11; Option A, owner-approved 19-12-2026): P2 — an
-- employee is made inactive only with an exit date. Forward-only; no existing row is changed.
--
--   * A new deactivation (status ACTIVE → INACTIVE) needs an exit date; so does an employee inserted as INACTIVE
--     (DMS_EMPLOYEE_EXIT_DATE_REQUIRED). An inactive employee's exit date is not cleared.
--   * Employees that are already inactive without an exit date when this migration runs are kept exactly as they
--     are: no exit date is inferred or backfilled (Q2). They are listed once, by id only, in
--     employee_p2_legacy_inactive, so db:verify can tell them from later deactivations. That list never changes.
--   * The S13 rules of 20261220000900 (no delete; code and creator fixed; the legacy nid / salary columns never
--     written, changed or cleared) are kept word for word.
--
-- Nothing here reads or prints a legacy nid / salary value; the notice reports a count only (S13, C6).
-- =============================================================================

-- ---------- 1. Inactive employees without an exit date at this point (kept unchanged; Q2) ----------------------
CREATE TABLE "employee_p2_legacy_inactive" (
    "employeeId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "employee_p2_legacy_inactive_pkey" PRIMARY KEY ("employeeId")
);
ALTER TABLE "employee_p2_legacy_inactive" ADD CONSTRAINT "employee_p2_legacy_inactive_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "employee_p2_legacy_inactive" ("employeeId")
SELECT "id" FROM "employees" WHERE "status" = 'INACTIVE' AND "exitDate" IS NULL;

DO $$
DECLARE v BIGINT;
BEGIN
  SELECT COUNT(*) INTO v FROM "employee_p2_legacy_inactive";
  RAISE NOTICE 'Step 6b employees: % inactive employee(s) without an exit date recorded as existing rows (kept unchanged, no exit date inferred)', v;
END $$;

-- The list is written once, above, and never changed afterwards.
CREATE OR REPLACE FUNCTION dms_guard_employee_p2_legacy() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'DMS_IMMUTABLE: the list of employees that were inactive without an exit date before P2 never changes' USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "employee_p2_legacy_inactive_guard" BEFORE INSERT OR UPDATE OR DELETE ON "employee_p2_legacy_inactive"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_employee_p2_legacy();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "employee_p2_legacy_inactive" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();

-- ---------- 2. Employee guard with the P2 rule (the S13 body of 20261220000900 unchanged) ----------------------
CREATE OR REPLACE FUNCTION dms_guard_employee() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_EMPLOYEE_IMMUTABLE: employees are never deleted; make them inactive instead' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."nid" IS NOT NULL OR NEW."salary" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_EMPLOYEE_LEGACY_FIELD: the legacy NID and salary fields are not used and cannot be given a value (S13)' USING ERRCODE = 'check_violation';
    END IF;
    -- P2: an employee created as inactive has an exit date.
    IF NEW."status" = 'INACTIVE' AND NEW."exitDate" IS NULL THEN
      RAISE EXCEPTION 'DMS_EMPLOYEE_EXIT_DATE_REQUIRED: set the exit date before making this employee inactive' USING ERRCODE = 'check_violation';
    END IF;
    NEW."createdAt" := clock_timestamp();
    NEW."updatedAt" := NEW."createdAt";
    RETURN NEW;
  END IF;
  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF NEW."id" <> OLD."id" OR NEW."code" <> OLD."code" OR NEW."createdAt" <> OLD."createdAt"
     OR NEW."createdById" IS DISTINCT FROM OLD."createdById" THEN
    RAISE EXCEPTION 'DMS_EMPLOYEE_IMMUTABLE: an employee keeps its code and creation record' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."nid" IS DISTINCT FROM OLD."nid" OR NEW."salary" IS DISTINCT FROM OLD."salary" THEN
    RAISE EXCEPTION 'DMS_EMPLOYEE_LEGACY_FIELD: the legacy NID and salary fields are never changed or cleared (S13)' USING ERRCODE = 'check_violation';
  END IF;
  -- P2: a new deactivation needs the exit date, and an inactive employee's exit date is not cleared. An employee
  -- that was already inactive without an exit date (Q2) may keep it that way while other fields change.
  IF NEW."status" = 'INACTIVE' AND NEW."exitDate" IS NULL AND (OLD."status" <> 'INACTIVE' OR OLD."exitDate" IS NOT NULL) THEN
    RAISE EXCEPTION 'DMS_EMPLOYEE_EXIT_DATE_REQUIRED: set the exit date before making this employee inactive' USING ERRCODE = 'check_violation';
  END IF;
  NEW."updatedAt" := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;
