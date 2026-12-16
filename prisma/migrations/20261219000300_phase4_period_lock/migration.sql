-- =============================================================================
-- Phase 4 (Accounting), migration D: period lock, year-end close, role protection
-- (owner decisions D2, D13, D15; requirements M2, M3; C4, C6).
--   * one "lockedThrough" date per financial year: no journal entry and no stock movement may be
--     dated on or before it, whatever document or path writes it;
--   * the lock moves forward with accounting:APPROVE (service); it moves back only through an
--     approved PERIOD_UNLOCK request, and a year closes only through an approved YEAR_END_CLOSE
--     request, both asked and approved by two different system Admin / Super Admin users;
--   * a closed financial year never reopens and never changes;
--   * role codes are fixed, and SUPER_ADMIN / ADMIN exist only as system roles, so a custom role
--     can never pass the Admin check.
-- =============================================================================

-- ---------- Period lock on every posting -------------------------------------
CREATE OR REPLACE FUNCTION dms_check_period_lock_entry() RETURNS trigger AS $$
DECLARE v_lock DATE;
BEGIN
  SELECT "lockedThrough" INTO v_lock FROM "financial_years" WHERE "id" = NEW."financialYearId";
  -- The year-end closing entry is dated the last day of a year already locked through that day;
  -- it posts only with an approved close (deferred check je_approval_required).
  IF v_lock IS NOT NULL AND NEW."date" <= v_lock AND NEW."source" <> 'YEAR_END_CLOSE' THEN
    RAISE EXCEPTION 'DMS_PERIOD_LOCKED: the books are locked through %. Use a later date.', to_char(v_lock, 'DD-MM-YYYY')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "je_check_period_lock" BEFORE INSERT ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION dms_check_period_lock_entry();

CREATE OR REPLACE FUNCTION dms_check_period_lock_stock() RETURNS trigger AS $$
DECLARE fy RECORD;
BEGIN
  SELECT "name", "isClosed", "lockedThrough" INTO fy FROM "financial_years"
    WHERE NEW."movementDate" BETWEEN "startDate" AND "endDate";
  IF fy."isClosed" THEN
    RAISE EXCEPTION 'DMS_PERIOD_LOCKED: financial year % is closed. Use a later date.', fy."name" USING ERRCODE = 'check_violation';
  END IF;
  IF fy."lockedThrough" IS NOT NULL AND NEW."movementDate" <= fy."lockedThrough" THEN
    RAISE EXCEPTION 'DMS_PERIOD_LOCKED: the books are locked through %. Use a later date.', to_char(fy."lockedThrough", 'DD-MM-YYYY')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sm_check_period_lock" BEFORE INSERT ON "stock_movements"
  FOR EACH ROW EXECUTE FUNCTION dms_check_period_lock_stock();

-- One closing entry per financial year.
CREATE UNIQUE INDEX "je_one_year_end_close" ON "journal_entries" ("financialYearId") WHERE "source" = 'YEAR_END_CLOSE';

-- ---------- Financial years: lock, unlock, close -----------------------------
CREATE OR REPLACE FUNCTION dms_guard_financial_year() RETURNS trigger AS $$
DECLARE v_today DATE := (now() AT TIME ZONE 'Asia/Dhaka')::date;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."isClosed" OR OLD."lockedThrough" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_FY_PROTECTED: a locked or closed financial year cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  -- A new year may only restrict posting, so it is not checked here (the service creates open years).
  IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;

  -- A closed year never reopens or changes (only which year is "current" may move).
  IF OLD."isClosed" THEN
    IF (to_jsonb(NEW) - 'isCurrent') IS DISTINCT FROM (to_jsonb(OLD) - 'isCurrent') THEN
      RAISE EXCEPTION 'DMS_FY_CLOSED_FINAL: a closed financial year can never be reopened or changed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."lockedThrough" IS NOT NULL AND (NEW."startDate" <> OLD."startDate" OR NEW."endDate" <> OLD."endDate") THEN
    RAISE EXCEPTION 'DMS_FY_PROTECTED: the dates of a locked financial year cannot change' USING ERRCODE = 'check_violation';
  END IF;

  -- Lock moved back: only with a fresh approved unlock by two Admin / Super Admin users, for exactly this date.
  IF OLD."lockedThrough" IS NOT NULL AND (NEW."lockedThrough" IS NULL OR NEW."lockedThrough" < OLD."lockedThrough") THEN
    IF NEW."lastUnlockApprovalId" IS NOT DISTINCT FROM OLD."lastUnlockApprovalId"
       OR NOT dms_approval_ok(NEW."lastUnlockApprovalId", 'PERIOD_UNLOCK', ARRAY[NEW."id"], true)
       OR NOT EXISTS (SELECT 1 FROM "approval_requests" WHERE "id" = NEW."lastUnlockApprovalId"
                        AND ("payload" ->> 'lockedThrough') IS NOT DISTINCT FROM to_char(NEW."lockedThrough", 'YYYY-MM-DD')) THEN
      RAISE EXCEPTION 'DMS_ADMIN_ONLY: moving the lock date back needs an unlock request approved by a second Admin or Super Admin'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."lastUnlockApprovalId" IS DISTINCT FROM OLD."lastUnlockApprovalId" THEN
    RAISE EXCEPTION 'DMS_FY_PROTECTED: an unlock approval is used only to move the lock date back' USING ERRCODE = 'check_violation';
  END IF;

  -- Lock moved forward: inside the year and not past today.
  IF NEW."lockedThrough" IS NOT NULL AND (OLD."lockedThrough" IS NULL OR NEW."lockedThrough" > OLD."lockedThrough") THEN
    IF NEW."lockedThrough" < NEW."startDate" OR NEW."lockedThrough" > NEW."endDate" OR NEW."lockedThrough" > v_today
       OR NEW."lockedAt" IS NULL OR NEW."lockedById" IS NULL THEN
      RAISE EXCEPTION 'DMS_FY_PROTECTED: the lock date must be inside the financial year and not after today' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- Close: only with an approved YEAR_END_CLOSE by two Admin / Super Admin users, locked through the last day.
  IF NEW."isClosed" THEN
    IF NOT dms_approval_ok(NEW."closeApprovalId", 'YEAR_END_CLOSE', ARRAY[NEW."id"], true)
       OR NEW."lockedThrough" IS DISTINCT FROM NEW."endDate" OR NEW."closedAt" IS NULL OR NEW."closedById" IS NULL THEN
      RAISE EXCEPTION 'DMS_ADMIN_ONLY: a financial year closes only through a close request approved by a second Admin or Super Admin'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."closeApprovalId" IS NOT NULL OR NEW."closedAt" IS NOT NULL OR NEW."closedById" IS NOT NULL THEN
    RAISE EXCEPTION 'DMS_FY_PROTECTED: close details are set only when the year closes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "fy_guard" BEFORE INSERT OR UPDATE OR DELETE ON "financial_years"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_financial_year();

-- ---------- Roles: fixed codes; Admin codes only on system roles -------------
CREATE OR REPLACE FUNCTION dms_guard_role() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."isSystem" THEN
      RAISE EXCEPTION 'DMS_ROLE_PROTECTED: system roles cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."code" <> OLD."code" OR NEW."isSystem" <> OLD."isSystem") THEN
    RAISE EXCEPTION 'DMS_ROLE_PROTECTED: a role''s code and system flag never change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."code" IN ('SUPER_ADMIN', 'ADMIN') AND NOT NEW."isSystem" THEN
    RAISE EXCEPTION 'DMS_ROLE_PROTECTED: the Admin and Super Admin codes belong to the system roles' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "role_guard" BEFORE INSERT OR UPDATE OR DELETE ON "roles"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_role();
