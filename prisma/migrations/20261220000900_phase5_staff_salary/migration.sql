-- =============================================================================
-- Phase 5 Step 6a (docs/PHASE5_STEP6_PLAN.md §4, §5, §11): staff and salary foundation. Forward-only; the only
-- existing rows changed are 6100 Salaries & Wages (made the system account SALARIES_EXPENSE; code, name, parent,
-- type, balance and postings unchanged) — and nothing else.
--
--   * employees: department, exit date, created / updated by; a guard (never deleted, code fixed, the legacy
--     nid / salary columns never written, changed or cleared — S13). The P2 exit-date rule for new deactivations
--     follows in sub-step 6b (Option A, owner-approved 19-12-2026).
--   * Salary structures (S2, S4, Q2), sheets (S3, S5, S7, S10b, P4, P7), sheet lines and components, payments
--     (S5-pay, S6, S10b), sheet reversals (S8, P1, P3) and payment reversals (S9, S10, P5, Q1, Q3).
--   * 2410 Salaries Payable (Payroll) — created by the seed — and the salary journals: every line names the
--     employee; 2410 only from salary documents; journals recorded by their documents; no raw reversal.
--   * dms_may_decide() for the two new approval types (§4.5.1); dms_is_salary_entry() for masking (§4.6).
--
-- Nothing here prints a legacy nid / salary value: the pre-check reports counts only (S13, C6).
-- =============================================================================

-- ---------- 1. Pre-checks (nothing is changed when one fails) -------------------------------------------------
DO $$
DECLARE c RECORD; v_nid BIGINT; v_salary BIGINT; v_inactive BIGINT;
BEGIN
  SELECT * INTO c FROM "chart_of_accounts" WHERE "code" = '6100';
  IF FOUND AND (c."type" <> 'EXPENSE' OR c."isGroup" OR NOT c."isActive"
                OR (c."systemKey" IS NOT NULL AND c."systemKey" <> 'SALARIES_EXPENSE')) THEN
    RAISE EXCEPTION 'DMS_SALARY_MIGRATION: account 6100 must be an active expense posting account without another system key before Step 6 can make it the salary expense account'
      USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "chart_of_accounts" WHERE "systemKey" IN ('SALARIES_EXPENSE', 'PAYROLL_PAYABLE') AND "code" NOT IN ('6100', '2410')) THEN
    RAISE EXCEPTION 'DMS_SALARY_MIGRATION: the salary system keys are already used by another account' USING ERRCODE = 'check_violation';
  END IF;
  -- Counts only: the values themselves are never read into a message (S13, C6).
  SELECT COUNT(*) FILTER (WHERE "nid" IS NOT NULL), COUNT(*) FILTER (WHERE "salary" IS NOT NULL), COUNT(*) FILTER (WHERE "status" = 'INACTIVE')
    INTO v_nid, v_salary, v_inactive FROM "employees";
  RAISE NOTICE 'Step 6 employees: % row(s) hold a legacy NID value and % row(s) a legacy salary value (kept, never shown or used); % inactive employee(s) without an exit date (kept unchanged, no exit date inferred)',
    v_nid, v_salary, v_inactive;
END $$;

-- ---------- 2. 6100 becomes the system account SALARIES_EXPENSE (S1 accounts) ------------------------------------
-- The Phase 4 account guard refuses turning an account into a system account; this one change is made with that
-- guard switched off for the statement only. Code, name, parent, type, normal balance, active flag and postings stay.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "chart_of_accounts" WHERE "code" = '6100' AND "systemKey" IS NULL) THEN
    ALTER TABLE "chart_of_accounts" DISABLE TRIGGER "coa_guard";
    UPDATE "chart_of_accounts" SET "isSystem" = true, "systemKey" = 'SALARIES_EXPENSE' WHERE "code" = '6100' AND "systemKey" IS NULL;
    ALTER TABLE "chart_of_accounts" ENABLE TRIGGER "coa_guard";
  END IF;
END $$;

-- ---------- 3. employees (additive) -------------------------------------------------------------------------------
ALTER TABLE "employees"
  ADD COLUMN "department" TEXT,
  ADD COLUMN "exitDate" DATE,
  ADD COLUMN "createdById" TEXT,
  ADD COLUMN "updatedById" TEXT;
ALTER TABLE "employees" ADD CONSTRAINT "employees_department" CHECK (
  "department" IS NULL OR ("department" = btrim("department") AND "department" <> '' AND char_length("department") <= 80));
ALTER TABLE "employees" ADD CONSTRAINT "employees_exit_after_join" CHECK (
  "exitDate" IS NULL OR "joinDate" IS NULL OR "exitDate" >= "joinDate");
ALTER TABLE "employees" ADD CONSTRAINT "employees_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "employees" ADD CONSTRAINT "employees_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Never deleted; id, code and creator fixed; the legacy nid / salary columns are never given a value, changed or
-- cleared (S13). Error messages never contain a legacy value. Timestamps come from the database clock.
CREATE OR REPLACE FUNCTION dms_guard_employee() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_EMPLOYEE_IMMUTABLE: employees are never deleted; make them inactive instead' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."nid" IS NOT NULL OR NEW."salary" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_EMPLOYEE_LEGACY_FIELD: the legacy NID and salary fields are not used and cannot be given a value (S13)' USING ERRCODE = 'check_violation';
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
  NEW."updatedAt" := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "employees_guard" BEFORE INSERT OR UPDATE OR DELETE ON "employees"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_employee();

-- ---------- 4. Helpers -------------------------------------------------------------------------------------------
-- The employee a login is linked to (users.employeeId), for S10b and Q3.
CREATE OR REPLACE FUNCTION dms_employee_of_user(p_user TEXT) RETURNS TEXT AS $$
  SELECT "employeeId" FROM "users" WHERE "id" = p_user
$$ LANGUAGE sql STABLE;

-- The user making a draft change (set by the application with set_config('dms.actor', <user id>, true) in the
-- same transaction; S7 records every user who changed a draft sheet).
CREATE OR REPLACE FUNCTION dms_salary_actor() RETURNS TEXT AS $$
  SELECT NULLIF(current_setting('dms.actor', true), '')
$$ LANGUAGE sql STABLE;

-- Today in Asia/Dhaka (database clock), and P7: a month's salary is approved only after the month has ended,
-- i.e. from the 1st of the next month (the last day itself is refused).
CREATE OR REPLACE FUNCTION dms_dhaka_today() RETURNS DATE AS $$
  SELECT (now() AT TIME ZONE 'Asia/Dhaka')::date
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION dms_salary_month_closed(p_period_end DATE, p_today DATE) RETURNS BOOLEAN AS $$
  SELECT p_today > p_period_end
$$ LANGUAGE sql IMMUTABLE;

-- ---------- 5. Salary structures (S2, S4, Q2) --------------------------------------------------------------------
CREATE TYPE "SalaryComponentType" AS ENUM ('ALLOWANCE', 'DEDUCTION');
CREATE TYPE "SalarySheetStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'POSTED', 'REVERSED');

CREATE TABLE "employee_salary_structures" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "gross" DECIMAL(18,2) NOT NULL,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3),
    CONSTRAINT "employee_salary_structures_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ess_month_start" CHECK ("effectiveFrom" = date_trunc('month', "effectiveFrom")::date),
    CONSTRAINT "ess_gross" CHECK ("gross" >= 0),
    CONSTRAINT "ess_note" CHECK ("note" IS NULL OR char_length("note") <= 300)
);
CREATE UNIQUE INDEX "employee_salary_structures_employeeId_effectiveFrom_key" ON "employee_salary_structures"("employeeId", "effectiveFrom");
ALTER TABLE "employee_salary_structures" ADD CONSTRAINT "employee_salary_structures_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "employee_salary_structure_components" (
    "id" TEXT NOT NULL,
    "structureId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "SalaryComponentType" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "note" TEXT,
    CONSTRAINT "employee_salary_structure_components_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "essc_name" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80),
    CONSTRAINT "essc_amount" CHECK ("amount" > 0),
    CONSTRAINT "essc_note" CHECK ("note" IS NULL OR char_length("note") <= 300)
);
CREATE INDEX "employee_salary_structure_components_structureId_idx" ON "employee_salary_structure_components"("structureId");
ALTER TABLE "employee_salary_structure_components" ADD CONSTRAINT "employee_salary_structure_components_structureId_fkey" FOREIGN KEY ("structureId") REFERENCES "employee_salary_structures"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- 6. Salary sheets, editors, lines, components (S2, S3, S5, S7, S8, S10b, P4, P7) ---------------------
CREATE TABLE "salary_sheets" (
    "id" TEXT NOT NULL,
    "sheetNo" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "status" "SalarySheetStatus" NOT NULL DEFAULT 'DRAFT',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "calculatedById" TEXT NOT NULL,
    "calculatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedById" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvalId" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "postedAt" TIMESTAMP(3),
    "journalEntryId" TEXT,
    CONSTRAINT "salary_sheets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ss_month_start" CHECK ("month" = date_trunc('month', "month")::date),
    CONSTRAINT "ss_period_end" CHECK ("periodEnd" = ("month" + INTERVAL '1 month' - INTERVAL '1 day')::date),
    -- P4: there is no stored APPROVED status; approval is recorded inside the posting (approvedById / approvedAt).
    CONSTRAINT "ss_state" CHECK (
      ("status" = 'DRAFT' AND "submittedById" IS NULL AND "submittedAt" IS NULL AND "approvalId" IS NULL
         AND "approvedById" IS NULL AND "approvedAt" IS NULL AND "postedAt" IS NULL AND "journalEntryId" IS NULL)
      OR ("status" = 'SUBMITTED' AND "submittedById" IS NOT NULL AND "submittedAt" IS NOT NULL AND "approvalId" IS NOT NULL
         AND "approvedById" IS NULL AND "approvedAt" IS NULL AND "postedAt" IS NULL AND "journalEntryId" IS NULL)
      OR ("status" IN ('POSTED', 'REVERSED') AND "submittedById" IS NOT NULL AND "approvalId" IS NOT NULL
         AND "approvedById" IS NOT NULL AND "approvedAt" IS NOT NULL AND "postedAt" IS NOT NULL AND "journalEntryId" IS NOT NULL))
);
CREATE UNIQUE INDEX "salary_sheets_sheetNo_key" ON "salary_sheets"("sheetNo");
CREATE UNIQUE INDEX "salary_sheets_approvalId_key" ON "salary_sheets"("approvalId");
CREATE UNIQUE INDEX "salary_sheets_journalEntryId_key" ON "salary_sheets"("journalEntryId");
-- One sheet per month; a new sheet only after the earlier one was reversed in full (M7, S8).
CREATE UNIQUE INDEX "salary_sheets_one_per_month" ON "salary_sheets"("month") WHERE "status" <> 'REVERSED';
CREATE INDEX "salary_sheets_month_idx" ON "salary_sheets"("month");
ALTER TABLE "salary_sheets" ADD CONSTRAINT "salary_sheets_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Every user who changed the draft (S7 makers), written only by the line / component guards.
CREATE TABLE "salary_sheet_editors" (
    "id" TEXT NOT NULL,
    "sheetId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "firstEditAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastEditAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "salary_sheet_editors_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "salary_sheet_editors_sheetId_userId_key" ON "salary_sheet_editors"("sheetId", "userId");
ALTER TABLE "salary_sheet_editors" ADD CONSTRAINT "salary_sheet_editors_sheetId_fkey" FOREIGN KEY ("sheetId") REFERENCES "salary_sheets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "salary_sheet_lines" (
    "id" TEXT NOT NULL,
    "sheetId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "structureId" TEXT NOT NULL,
    "gross" DECIMAL(18,2) NOT NULL,
    "allowances" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "deductions" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "net" DECIMAL(18,2) NOT NULL,
    "note" TEXT,
    CONSTRAINT "salary_sheet_lines_pkey" PRIMARY KEY ("id"),
    -- B4 / M7: net = gross + allowances − deductions; every term and the net are zero or more.
    CONSTRAINT "ssl_formula" CHECK ("net" = "gross" + "allowances" - "deductions" AND "net" >= 0
      AND "gross" >= 0 AND "allowances" >= 0 AND "deductions" >= 0),
    CONSTRAINT "ssl_note" CHECK ("note" IS NULL OR char_length("note") <= 300)
);
CREATE UNIQUE INDEX "salary_sheet_lines_sheetId_employeeId_key" ON "salary_sheet_lines"("sheetId", "employeeId");
CREATE INDEX "salary_sheet_lines_employeeId_idx" ON "salary_sheet_lines"("employeeId");
CREATE INDEX "salary_sheet_lines_structureId_idx" ON "salary_sheet_lines"("structureId");
ALTER TABLE "salary_sheet_lines" ADD CONSTRAINT "salary_sheet_lines_sheetId_fkey" FOREIGN KEY ("sheetId") REFERENCES "salary_sheets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "salary_sheet_lines" ADD CONSTRAINT "salary_sheet_lines_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "salary_sheet_lines" ADD CONSTRAINT "salary_sheet_lines_structureId_fkey" FOREIGN KEY ("structureId") REFERENCES "employee_salary_structures"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "salary_sheet_line_components" (
    "id" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "SalaryComponentType" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "note" TEXT,
    "recurring" BOOLEAN NOT NULL,
    "adjustsSheetId" TEXT,
    CONSTRAINT "salary_sheet_line_components_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sslc_name" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80),
    CONSTRAINT "sslc_amount" CHECK ("amount" > 0),
    CONSTRAINT "sslc_note" CHECK ("note" IS NULL OR char_length("note") <= 300),
    -- A correction of an earlier posted month (S8) is a one-time component.
    CONSTRAINT "sslc_adjustment_one_time" CHECK ("adjustsSheetId" IS NULL OR NOT "recurring")
);
CREATE INDEX "salary_sheet_line_components_lineId_idx" ON "salary_sheet_line_components"("lineId");
CREATE INDEX "salary_sheet_line_components_adjustsSheetId_idx" ON "salary_sheet_line_components"("adjustsSheetId");
ALTER TABLE "salary_sheet_line_components" ADD CONSTRAINT "salary_sheet_line_components_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "salary_sheet_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "salary_sheet_line_components" ADD CONSTRAINT "salary_sheet_line_components_adjustsSheetId_fkey" FOREIGN KEY ("adjustsSheetId") REFERENCES "salary_sheets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- 7. Salary payments and reversal documents (S5-pay, S6, S8, S9, S10, S10b, P1, P3, P5, Q1, Q3) --------
CREATE TABLE "salary_payments" (
    "id" TEXT NOT NULL,
    "paymentNo" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "sheetLineId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "moneyAccountId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "journalEntryId" TEXT NOT NULL,
    CONSTRAINT "salary_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sp_amount_positive" CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX "salary_payments_paymentNo_key" ON "salary_payments"("paymentNo");
CREATE UNIQUE INDEX "salary_payments_journalEntryId_key" ON "salary_payments"("journalEntryId");
CREATE INDEX "salary_payments_sheetLineId_idx" ON "salary_payments"("sheetLineId");
CREATE INDEX "salary_payments_employeeId_date_idx" ON "salary_payments"("employeeId", "date");
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_sheetLineId_fkey" FOREIGN KEY ("sheetLineId") REFERENCES "salary_sheet_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_moneyAccountId_fkey" FOREIGN KEY ("moneyAccountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "salary_sheet_reversals" (
    "id" TEXT NOT NULL,
    "reversalNo" TEXT NOT NULL,
    "sheetId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "approvalId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "journalEntryId" TEXT,
    CONSTRAINT "salary_sheet_reversals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ssr_reason" CHECK (btrim("reason") <> '')
);
CREATE UNIQUE INDEX "salary_sheet_reversals_reversalNo_key" ON "salary_sheet_reversals"("reversalNo");
CREATE UNIQUE INDEX "salary_sheet_reversals_sheetId_key" ON "salary_sheet_reversals"("sheetId");
CREATE UNIQUE INDEX "salary_sheet_reversals_approvalId_key" ON "salary_sheet_reversals"("approvalId");
CREATE UNIQUE INDEX "salary_sheet_reversals_journalEntryId_key" ON "salary_sheet_reversals"("journalEntryId");
ALTER TABLE "salary_sheet_reversals" ADD CONSTRAINT "salary_sheet_reversals_sheetId_fkey" FOREIGN KEY ("sheetId") REFERENCES "salary_sheets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "salary_sheet_reversals" ADD CONSTRAINT "salary_sheet_reversals_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "salary_payment_reversals" (
    "id" TEXT NOT NULL,
    "reversalNo" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "approvalId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "journalEntryId" TEXT NOT NULL,
    CONSTRAINT "salary_payment_reversals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "spr_reason" CHECK (btrim("reason") <> '')
);
CREATE UNIQUE INDEX "salary_payment_reversals_reversalNo_key" ON "salary_payment_reversals"("reversalNo");
CREATE UNIQUE INDEX "salary_payment_reversals_paymentId_key" ON "salary_payment_reversals"("paymentId");
CREATE UNIQUE INDEX "salary_payment_reversals_approvalId_key" ON "salary_payment_reversals"("approvalId");
CREATE UNIQUE INDEX "salary_payment_reversals_journalEntryId_key" ON "salary_payment_reversals"("journalEntryId");
ALTER TABLE "salary_payment_reversals" ADD CONSTRAINT "salary_payment_reversals_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "salary_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "salary_payment_reversals" ADD CONSTRAINT "salary_payment_reversals_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The structure in force for an employee in a month: the latest effectiveFrom on or before the month's first day (S4).
CREATE OR REPLACE FUNCTION dms_salary_structure_in_force(p_employee TEXT, p_month DATE) RETURNS TEXT AS $$
  SELECT "id" FROM "employee_salary_structures"
   WHERE "employeeId" = p_employee AND "effectiveFrom" <= p_month
   ORDER BY "effectiveFrom" DESC LIMIT 1
$$ LANGUAGE sql STABLE;

-- A structure is locked once a submitted or posted sheet line used it, and no structure of an employee may start
-- on or before the month of a submitted or posted sheet that includes that employee.
CREATE OR REPLACE FUNCTION dms_salary_structure_locked(p_structure TEXT, p_employee TEXT, p_from DATE) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM "salary_sheet_lines" l JOIN "salary_sheets" s ON s."id" = l."sheetId"
     WHERE s."status" IN ('SUBMITTED', 'POSTED')
       AND (l."structureId" = p_structure OR (l."employeeId" = p_employee AND s."month" >= p_from)))
$$ LANGUAGE sql STABLE;

-- Paid on a sheet line: payments less reversed payments (S6; never stored).
CREATE OR REPLACE FUNCTION dms_salary_line_paid(p_line TEXT) RETURNS NUMERIC AS $$
  SELECT COALESCE(SUM(p."amount"), 0) - COALESCE(SUM(p."amount") FILTER (WHERE r."id" IS NOT NULL), 0)
    FROM "salary_payments" p LEFT JOIN "salary_payment_reversals" r ON r."paymentId" = p."id"
   WHERE p."sheetLineId" = p_line
$$ LANGUAGE sql STABLE;

-- An employee's 2410 balance (credit − debit), from journal lines only.
CREATE OR REPLACE FUNCTION dms_payroll_balance(p_employee TEXT) RETURNS NUMERIC AS $$
  SELECT COALESCE(SUM(l."credit" - l."debit"), 0)
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
   WHERE l."employeeId" = p_employee AND c."systemKey" = 'PAYROLL_PAYABLE'
$$ LANGUAGE sql STABLE;

-- ---------- 8. Structure guards ----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION dms_guard_salary_structure() RETURNS trigger AS $$
DECLARE e RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: salary structures are never deleted; add a new structure from a later month' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('salary_employee:' || NEW."employeeId"));
  IF TG_OP = 'INSERT' THEN
    SELECT "status"::text AS status, "exitDate" INTO e FROM "employees" WHERE "id" = NEW."employeeId" FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'DMS_SALARY_INVALID: employee not found' USING ERRCODE = 'check_violation';
    END IF;
    -- Q2: an employee already inactive without an exit date gets no new structure until the exit date is entered.
    IF e.status = 'INACTIVE' AND e."exitDate" IS NULL THEN
      RAISE EXCEPTION 'DMS_SALARY_STRUCTURE_EXIT_DATE_REQUIRED: enter this employee''s exit date before adding a salary structure'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT dms_approver_can(NEW."createdById", 'salary', 'CREATE') THEN
      RAISE EXCEPTION 'DMS_SALARY_INVALID: salary structures are managed with salary:CREATE' USING ERRCODE = 'check_violation';
    END IF;
    IF dms_salary_structure_locked(NEW."id", NEW."employeeId", NEW."effectiveFrom") THEN
      RAISE EXCEPTION 'DMS_SALARY_STRUCTURE_LOCKED: a submitted or posted salary sheet already covers this month for this employee; start the structure from a later month'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW."createdAt" := clock_timestamp();
    NEW."updatedById" := NULL;
    NEW."updatedAt" := NULL;
    RETURN NEW;
  END IF;
  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF NEW."id" <> OLD."id" OR NEW."employeeId" <> OLD."employeeId" OR NEW."createdById" <> OLD."createdById" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a salary structure keeps its employee and creation record' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."updatedById" IS NULL OR NOT dms_approver_can(NEW."updatedById", 'salary', 'CREATE') THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: salary structures are managed with salary:CREATE' USING ERRCODE = 'check_violation';
  END IF;
  IF dms_salary_structure_locked(OLD."id", OLD."employeeId", OLD."effectiveFrom")
     OR dms_salary_structure_locked(OLD."id", OLD."employeeId", NEW."effectiveFrom") THEN
    RAISE EXCEPTION 'DMS_SALARY_STRUCTURE_LOCKED: this structure was used by a submitted or posted salary sheet; add a new structure from a later month'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW."updatedAt" := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "employee_salary_structures_guard" BEFORE INSERT OR UPDATE OR DELETE ON "employee_salary_structures"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_salary_structure();

CREATE OR REPLACE FUNCTION dms_guard_salary_structure_component() RETURNS trigger AS $$
DECLARE s RECORD; v_sid TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."structureId" <> OLD."structureId" THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a structure component stays with its structure' USING ERRCODE = 'check_violation';
  END IF;
  v_sid := CASE WHEN TG_OP = 'DELETE' THEN OLD."structureId" ELSE NEW."structureId" END;
  SELECT * INTO s FROM "employee_salary_structures" WHERE "id" = v_sid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: salary structure not found' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('salary_employee:' || s."employeeId"));
  IF dms_salary_structure_locked(s."id", s."employeeId", s."effectiveFrom") THEN
    RAISE EXCEPTION 'DMS_SALARY_STRUCTURE_LOCKED: this structure was used by a submitted or posted salary sheet; add a new structure from a later month'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "employee_salary_structure_components_guard" BEFORE INSERT OR UPDATE OR DELETE ON "employee_salary_structure_components"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_salary_structure_component();

-- ---------- 9. Sheet guard (S3, S7, S10b, P4, P7) -----------------------------------------------------------------
CREATE OR REPLACE FUNCTION dms_guard_salary_sheet() RETURNS trigger AS $$
DECLARE a RECORD; v_today DATE := dms_dhaka_today();
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: salary sheets are never deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' OR NEW."submittedById" IS NOT NULL OR NEW."approvalId" IS NOT NULL OR NEW."approvedById" IS NOT NULL
       OR NEW."journalEntryId" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_SALARY_INVALID: a salary sheet starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT dms_approver_can(NEW."createdById", 'salary', 'CREATE') OR NEW."calculatedById" <> NEW."createdById" THEN
      RAISE EXCEPTION 'DMS_SALARY_INVALID: generating a salary sheet needs salary:CREATE' USING ERRCODE = 'check_violation';
    END IF;
    -- S3: a sheet may be generated during or after its month, never before.
    IF NEW."month" > date_trunc('month', v_today)::date THEN
      RAISE EXCEPTION 'DMS_SALARY_INVALID: a salary sheet is generated during or after its month' USING ERRCODE = 'check_violation';
    END IF;
    NEW."createdAt" := clock_timestamp();
    NEW."calculatedAt" := NEW."createdAt";
    RETURN NEW;
  END IF;

  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF NEW."id" <> OLD."id" OR NEW."sheetNo" <> OLD."sheetNo" OR NEW."month" <> OLD."month" OR NEW."periodEnd" <> OLD."periodEnd"
     OR NEW."createdById" <> OLD."createdById" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a salary sheet keeps its number, month and creator' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" = 'REVERSED' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a reversed salary sheet never changes' USING ERRCODE = 'check_violation';
  END IF;

  IF OLD."status" = 'DRAFT' AND NEW."status" = 'DRAFT' THEN
    -- Recalculation by a salary:CREATE user.
    IF NOT dms_approver_can(NEW."calculatedById", 'salary', 'CREATE') THEN
      RAISE EXCEPTION 'DMS_SALARY_INVALID: a draft is recalculated with salary:CREATE' USING ERRCODE = 'check_violation';
    END IF;
    NEW."calculatedAt" := clock_timestamp();
    RETURN NEW;
  END IF;

  IF OLD."status" = 'DRAFT' AND NEW."status" = 'SUBMITTED' THEN
    -- S3: submission is allowed before the month ends; it opens the sheet's own SALARY_SHEET request.
    SELECT * INTO a FROM "approval_requests" WHERE "id" = NEW."approvalId";
    IF NEW."calculatedById" <> OLD."calculatedById" OR NOT dms_approver_can(NEW."submittedById", 'salary', 'CREATE')
       OR NOT FOUND OR a."type" <> 'SALARY_SHEET' OR a."entityId" <> NEW."id" OR a."status" <> 'PENDING'
       OR a."requestedById" <> NEW."submittedById" THEN
      RAISE EXCEPTION 'DMS_SALARY_INVALID: a sheet is submitted by a salary:CREATE user with its own salary sheet approval request' USING ERRCODE = 'check_violation';
    END IF;
    NEW."submittedAt" := clock_timestamp();
    RETURN NEW;
  END IF;

  IF OLD."status" = 'SUBMITTED' AND NEW."status" = 'DRAFT' THEN
    -- Rejected: back to draft (the decided request stays in approval_requests).
    SELECT * INTO a FROM "approval_requests" WHERE "id" = OLD."approvalId";
    IF NOT FOUND OR a."status" NOT IN ('REJECTED', 'CANCELLED') OR NEW."calculatedById" <> OLD."calculatedById" THEN
      RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: a submitted salary sheet returns to draft only when its request is rejected' USING ERRCODE = 'check_violation';
    END IF;
    NEW."submittedAt" := NULL;
    RETURN NEW;
  END IF;

  IF OLD."status" = 'SUBMITTED' AND NEW."status" = 'POSTED' THEN
    -- P4: the approval is recorded with the posting, in one transaction; there is no stored APPROVED status.
    SELECT * INTO a FROM "approval_requests" WHERE "id" = NEW."approvalId";
    IF NEW."approvalId" IS DISTINCT FROM OLD."approvalId" OR NEW."submittedById" IS DISTINCT FROM OLD."submittedById"
       OR NEW."calculatedById" <> OLD."calculatedById"
       OR NOT dms_approval_ok(NEW."approvalId", 'SALARY_SHEET', ARRAY[NEW."id"], false)
       OR a."decidedById" IS DISTINCT FROM NEW."approvedById" OR a."requestedById" <> NEW."submittedById"
       OR NOT dms_may_decide(NEW."approvedById", 'SALARY_SHEET', 'SalarySheet', NEW."id") THEN
      RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: a salary sheet posts only through its own approval by another user holding salary:APPROVE'
        USING ERRCODE = 'check_violation';
    END IF;
    -- S7: no maker approves — the creator, the last calculator, every draft editor and the submitter.
    IF NEW."approvedById" IN (NEW."createdById", NEW."calculatedById", NEW."submittedById")
       OR EXISTS (SELECT 1 FROM "salary_sheet_editors" WHERE "sheetId" = NEW."id" AND "userId" = NEW."approvedById") THEN
      RAISE EXCEPTION 'DMS_SALARY_MAKER: a user who created, edited or submitted this salary sheet cannot approve it' USING ERRCODE = 'check_violation';
    END IF;
    -- S10b: no approver with their own line on the sheet.
    IF EXISTS (SELECT 1 FROM "salary_sheet_lines" l WHERE l."sheetId" = NEW."id" AND l."employeeId" = dms_employee_of_user(NEW."approvedById")) THEN
      RAISE EXCEPTION 'DMS_SALARY_OWN_LINE: a user cannot approve a salary sheet that contains their own salary' USING ERRCODE = 'check_violation';
    END IF;
    -- P7 (C1, S3): from the 1st of the following month only.
    IF NOT dms_salary_month_closed(NEW."periodEnd", v_today) THEN
      RAISE EXCEPTION 'DMS_SALARY_MONTH_OPEN: salary for % can be approved from %', to_char(NEW."month", 'Mon YYYY'), to_char(NEW."periodEnd" + 1, 'DD-MM-YYYY')
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."journalEntryId" IS NULL THEN
      RAISE EXCEPTION 'DMS_SALARY_INVALID: a posted salary sheet has its salary journal' USING ERRCODE = 'check_violation';
    END IF;
    NEW."approvedAt" := clock_timestamp();
    NEW."postedAt" := NEW."approvedAt";
    RETURN NEW;
  END IF;

  IF OLD."status" = 'POSTED' AND NEW."status" = 'REVERSED' THEN
    IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status')
       OR NOT EXISTS (SELECT 1 FROM "salary_sheet_reversals" WHERE "sheetId" = NEW."id") THEN
      RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a posted salary sheet is reversed only by its sheet reversal document' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" = 'POSTED' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a posted salary sheet never changes; correct it in a later month or reverse it' USING ERRCODE = 'check_violation';
  END IF;
  RAISE EXCEPTION 'DMS_SALARY_INVALID: a salary sheet moves draft → submitted → posted (or back to draft when rejected), and posted → reversed only by its reversal document'
    USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "salary_sheets_guard" BEFORE INSERT OR UPDATE OR DELETE ON "salary_sheets"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_salary_sheet();

-- At COMMIT, a sheet entering SUBMITTED or POSTED still matches the structures and eligibility of its month (S4,
-- S5), has a line with pay, and a posted sheet's journal is Dr 6100 / Cr 2410 per employee for each line's net,
-- source SALARY, dated the month's last day (S3, P7).
CREATE OR REPLACE FUNCTION dms_check_salary_sheet() RETURNS trigger AS $$
DECLARE s RECORD; l RECORD; e RECORD; v_struct TEXT; v_total NUMERIC; v_count BIGINT; v_ok BOOLEAN;
BEGIN
  SELECT * INTO s FROM "salary_sheets" WHERE "id" = NEW."id";
  IF s."status" NOT IN ('SUBMITTED', 'POSTED') THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" = s."status" THEN RETURN NULL; END IF;

  SELECT COALESCE(SUM("net"), 0), COUNT(*) FILTER (WHERE "net" > 0) INTO v_total, v_count FROM "salary_sheet_lines" WHERE "sheetId" = s."id";
  IF v_count = 0 THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: a salary sheet needs at least one employee with pay before it is submitted' USING ERRCODE = 'check_violation';
  END IF;
  FOR l IN SELECT * FROM "salary_sheet_lines" WHERE "sheetId" = s."id" ORDER BY "employeeId" LOOP
    PERFORM pg_advisory_xact_lock(hashtext('salary_employee:' || l."employeeId"));
    SELECT "joinDate", "exitDate" INTO e FROM "employees" WHERE "id" = l."employeeId";
    v_struct := dms_salary_structure_in_force(l."employeeId", s."month");
    IF e."joinDate" IS NULL OR e."joinDate" > s."periodEnd" OR (e."exitDate" IS NOT NULL AND e."exitDate" < s."month")
       OR v_struct IS DISTINCT FROM l."structureId"
       OR l."gross" <> (SELECT "gross" FROM "employee_salary_structures" WHERE "id" = l."structureId")
       OR EXISTS (
         (SELECT "name", "type", "amount" FROM "employee_salary_structure_components" WHERE "structureId" = l."structureId"
          EXCEPT ALL
          SELECT "name", "type", "amount" FROM "salary_sheet_line_components" WHERE "lineId" = l."id" AND "recurring")
         UNION ALL
         (SELECT "name", "type", "amount" FROM "salary_sheet_line_components" WHERE "lineId" = l."id" AND "recurring"
          EXCEPT ALL
          SELECT "name", "type", "amount" FROM "employee_salary_structure_components" WHERE "structureId" = l."structureId")) THEN
      RAISE EXCEPTION 'DMS_SALARY_STALE: the salary structures or employee dates changed since this sheet was calculated; recalculate it'
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  IF s."status" = 'POSTED' THEN
    SELECT * INTO e FROM "journal_entries" WHERE "id" = s."journalEntryId";
    SELECT COUNT(*) = 2 * v_count AND bool_and(jl."employeeId" IS NOT NULL) INTO v_ok
      FROM "journal_entry_lines" jl WHERE jl."journalEntryId" = s."journalEntryId";
    IF e."source" <> 'SALARY' OR e."sourceId" IS DISTINCT FROM s."id" OR e."date" <> s."periodEnd" OR e."totalDebit" <> v_total
       OR NOT COALESCE(v_ok, false)
       OR EXISTS (
         (SELECT "employeeId", "net" FROM "salary_sheet_lines" WHERE "sheetId" = s."id" AND "net" > 0
          EXCEPT ALL
          SELECT jl."employeeId", jl."debit" FROM "journal_entry_lines" jl JOIN "chart_of_accounts" c ON c."id" = jl."accountId"
           WHERE jl."journalEntryId" = s."journalEntryId" AND c."systemKey" = 'SALARIES_EXPENSE' AND jl."credit" = 0)
         UNION ALL
         (SELECT "employeeId", "net" FROM "salary_sheet_lines" WHERE "sheetId" = s."id" AND "net" > 0
          EXCEPT ALL
          SELECT jl."employeeId", jl."credit" FROM "journal_entry_lines" jl JOIN "chart_of_accounts" c ON c."id" = jl."accountId"
           WHERE jl."journalEntryId" = s."journalEntryId" AND c."systemKey" = 'PAYROLL_PAYABLE' AND jl."debit" = 0)) THEN
      RAISE EXCEPTION 'DMS_SALARY_INVALID: a salary sheet''s journal is Dr Salaries & Wages / Cr Salaries Payable (Payroll) per employee for each net, dated the month''s last day'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "salary_sheets_check"
  AFTER INSERT OR UPDATE ON "salary_sheets"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_salary_sheet();

-- P4: a salary sheet request is decided together with its sheet — approved only with the posting, rejected or
-- cancelled only with the sheet's return to draft — so no request stays approved while its sheet is unposted.
CREATE OR REPLACE FUNCTION dms_check_salary_sheet_decision() RETURNS trigger AS $$
BEGIN
  IF NEW."type" <> 'SALARY_SHEET' OR OLD."status" <> 'PENDING' OR NEW."status" = 'PENDING' THEN RETURN NULL; END IF;
  IF NEW."status" = 'APPROVED' AND NOT EXISTS (
       SELECT 1 FROM "salary_sheets" WHERE "approvalId" = NEW."id" AND "status" IN ('POSTED', 'REVERSED')) THEN
    RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: a salary sheet approval is recorded only with the posting of its sheet (P4)' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" IN ('REJECTED', 'CANCELLED') AND EXISTS (SELECT 1 FROM "salary_sheets" WHERE "approvalId" = NEW."id") THEN
    RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: a rejected salary sheet returns to draft in the same transaction' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "approval_requests_salary_sheet"
  AFTER UPDATE ON "approval_requests"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_salary_sheet_decision();

-- Draft lines and components change only while their sheet is a draft, by a salary:CREATE user who is recorded
-- as an editor (S7). The editors table itself is never changed except for the last edit time, never deleted.
CREATE OR REPLACE FUNCTION dms_record_salary_editor(p_sheet TEXT) RETURNS VOID AS $$
DECLARE v_actor TEXT := dms_salary_actor();
BEGIN
  IF v_actor IS NULL OR NOT dms_approver_can(v_actor, 'salary', 'CREATE') THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: draft salary changes are made by a salary:CREATE user recorded as an editor' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO "salary_sheet_editors" ("id", "sheetId", "userId", "firstEditAt", "lastEditAt")
  VALUES ('sse_' || md5(p_sheet || ':' || v_actor), p_sheet, v_actor, clock_timestamp(), clock_timestamp())
  ON CONFLICT ("sheetId", "userId") DO UPDATE SET "lastEditAt" = clock_timestamp();
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION dms_guard_salary_sheet_editor() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: salary sheet editors are never removed' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND ((to_jsonb(NEW) - 'lastEditAt') IS DISTINCT FROM (to_jsonb(OLD) - 'lastEditAt')) THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a salary sheet editor record never changes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "salary_sheet_editors_guard" BEFORE UPDATE OR DELETE ON "salary_sheet_editors"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_salary_sheet_editor();

CREATE OR REPLACE FUNCTION dms_guard_salary_sheet_line() RETURNS trigger AS $$
DECLARE s RECORD; e RECORD; v_struct TEXT; v_sid TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."sheetId" <> OLD."sheetId" OR NEW."employeeId" <> OLD."employeeId") THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a salary sheet line keeps its sheet and employee' USING ERRCODE = 'check_violation';
  END IF;
  v_sid := CASE WHEN TG_OP = 'DELETE' THEN OLD."sheetId" ELSE NEW."sheetId" END;
  SELECT * INTO s FROM "salary_sheets" WHERE "id" = v_sid FOR UPDATE;
  IF NOT FOUND OR s."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: only a draft salary sheet''s lines change' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM dms_record_salary_editor(s."id");
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  -- S5: joined by the month's last day, not left before its first day, with the structure in force (S4).
  SELECT "joinDate", "exitDate" INTO e FROM "employees" WHERE "id" = NEW."employeeId";
  IF e."joinDate" IS NULL OR e."joinDate" > s."periodEnd" OR (e."exitDate" IS NOT NULL AND e."exitDate" < s."month") THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: the employee is not eligible for this month (join and exit dates, S5)' USING ERRCODE = 'check_violation';
  END IF;
  v_struct := dms_salary_structure_in_force(NEW."employeeId", s."month");
  IF v_struct IS NULL OR v_struct <> NEW."structureId"
     OR NEW."gross" <> (SELECT "gross" FROM "employee_salary_structures" WHERE "id" = NEW."structureId") THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: a sheet line uses the employee''s salary structure in force for the month and its gross salary (S4, S5)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "salary_sheet_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "salary_sheet_lines"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_salary_sheet_line();

CREATE OR REPLACE FUNCTION dms_guard_salary_sheet_line_component() RETURNS trigger AS $$
DECLARE s RECORD; v_lid TEXT; adj RECORD;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."lineId" <> OLD."lineId" THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a component stays with its sheet line' USING ERRCODE = 'check_violation';
  END IF;
  v_lid := CASE WHEN TG_OP = 'DELETE' THEN OLD."lineId" ELSE NEW."lineId" END;
  SELECT sh.* INTO s FROM "salary_sheets" sh JOIN "salary_sheet_lines" l ON l."sheetId" = sh."id" WHERE l."id" = v_lid FOR UPDATE OF sh;
  IF NOT FOUND OR s."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: only a draft salary sheet''s components change' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM dms_record_salary_editor(s."id");
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  -- S8: an adjustment names an earlier, posted sheet.
  IF NEW."adjustsSheetId" IS NOT NULL THEN
    SELECT "status"::text AS status, "month" INTO adj FROM "salary_sheets" WHERE "id" = NEW."adjustsSheetId";
    IF NOT FOUND OR adj.status <> 'POSTED' OR adj."month" >= s."month" THEN
      RAISE EXCEPTION 'DMS_SALARY_INVALID: an adjustment corrects an earlier posted salary sheet' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "salary_sheet_line_components_guard" BEFORE INSERT OR UPDATE OR DELETE ON "salary_sheet_line_components"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_salary_sheet_line_component();

-- At COMMIT, a line's allowances and deductions are the sums of its components by type (S2).
CREATE OR REPLACE FUNCTION dms_check_salary_line_sums() RETURNS trigger AS $$
DECLARE v_line TEXT; l RECORD; v_a NUMERIC; v_d NUMERIC;
BEGIN
  IF TG_TABLE_NAME = 'salary_sheet_lines' THEN
    v_line := NEW."id";
  ELSIF TG_OP = 'DELETE' THEN
    v_line := OLD."lineId";
  ELSE
    v_line := NEW."lineId";
  END IF;
  SELECT * INTO l FROM "salary_sheet_lines" WHERE "id" = v_line;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT COALESCE(SUM("amount") FILTER (WHERE "type" = 'ALLOWANCE'), 0), COALESCE(SUM("amount") FILTER (WHERE "type" = 'DEDUCTION'), 0)
    INTO v_a, v_d FROM "salary_sheet_line_components" WHERE "lineId" = v_line;
  IF l."allowances" <> v_a OR l."deductions" <> v_d THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: a line''s allowances and deductions are the sums of its components' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "salary_sheet_lines_sums"
  AFTER INSERT OR UPDATE ON "salary_sheet_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_salary_line_sums();
CREATE CONSTRAINT TRIGGER "salary_sheet_line_components_sums"
  AFTER INSERT OR UPDATE OR DELETE ON "salary_sheet_line_components"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_salary_line_sums();

-- ---------- 10. Payment guard and journal (S5-pay, S6, S10b) ------------------------------------------------------
CREATE OR REPLACE FUNCTION dms_guard_salary_payment() RETURNS trigger AS $$
DECLARE l RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: salary payments are never changed or deleted; reverse them with a payment reversal' USING ERRCODE = 'check_violation';
  END IF;
  SELECT ln."employeeId", sh."status"::text AS status, sh."periodEnd" INTO l
    FROM "salary_sheet_lines" ln JOIN "salary_sheets" sh ON sh."id" = ln."sheetId" WHERE ln."id" = NEW."sheetLineId" FOR UPDATE OF ln;
  IF NOT FOUND OR l.status <> 'POSTED' THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: salary is paid only on a line of a posted salary sheet' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."employeeId" <> l."employeeId" THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: a salary payment goes to the employee of its sheet line' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."date" < l."periodEnd" THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: a salary payment is dated on or after the salary month''s last day' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT dms_approver_can(NEW."createdById", 'salary', 'POST') THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: recording a salary payment needs salary:POST' USING ERRCODE = 'check_violation';
  END IF;
  IF dms_employee_of_user(NEW."createdById") = NEW."employeeId" THEN
    RAISE EXCEPTION 'DMS_SALARY_OWN_PAYMENT: a user cannot record a salary payment to themselves' USING ERRCODE = 'check_violation';
  END IF;
  NEW."createdAt" := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "salary_payments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "salary_payments"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_salary_payment();

CREATE OR REPLACE FUNCTION dms_check_salary_payment() RETURNS trigger AS $$
DECLARE v_coa TEXT; e RECORD; v_ok BOOLEAN; v_net NUMERIC;
BEGIN
  SELECT "coaId" INTO v_coa FROM "accounts" WHERE "id" = NEW."moneyAccountId";
  SELECT * INTO e FROM "journal_entries" WHERE "id" = NEW."journalEntryId";
  SELECT COUNT(*) = 2
     AND bool_or(c."systemKey" = 'PAYROLL_PAYABLE' AND l."debit" = NEW."amount" AND l."credit" = 0 AND l."employeeId" = NEW."employeeId")
     AND bool_or(l."accountId" = v_coa AND l."credit" = NEW."amount" AND l."debit" = 0 AND l."employeeId" = NEW."employeeId")
    INTO v_ok
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE l."journalEntryId" = NEW."journalEntryId";
  IF e."source" <> 'SALARY_PAYMENT' OR e."sourceId" IS DISTINCT FROM NEW."id" OR e."date" <> NEW."date" OR NOT COALESCE(v_ok, false) THEN
    RAISE EXCEPTION 'DMS_SALARY_INVALID: a salary payment''s journal is Dr Salaries Payable (Payroll) / Cr its money account for its amount, naming the employee'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT "net" INTO v_net FROM "salary_sheet_lines" WHERE "id" = NEW."sheetLineId";
  IF dms_salary_line_paid(NEW."sheetLineId") > v_net THEN
    RAISE EXCEPTION 'DMS_SALARY_OVERPAID: a salary payment cannot exceed the unpaid net salary of its sheet line (S6)' USING ERRCODE = 'check_violation';
  END IF;
  IF dms_payroll_balance(NEW."employeeId") < 0 THEN
    RAISE EXCEPTION 'DMS_SALARY_OVERPAID: an employee''s Salaries Payable (Payroll) cannot become negative' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "salary_payments_journal"
  AFTER INSERT ON "salary_payments"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_salary_payment();

-- ---------- 11. Sheet reversal document (S8, P1, P3; C2) --------------------------------------------------------
-- Only for a posted sheet on which no payment was ever recorded (even one later reversed). salary:APPROVE and a
-- reason; the threshold posting.journalApprovalThreshold on the sheet journal's total: at or below it a direct
-- reversal, never by the sheet's original poster (its approver); above it an approved SALARY_SHEET_REVERSAL request
-- for this sheet, used once, requester ≠ approver (O1: the original poster may approve another user's request).
CREATE OR REPLACE FUNCTION dms_guard_salary_sheet_reversal() RETURNS trigger AS $$
DECLARE s RECORD; v_total NUMERIC;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: salary sheet reversals are never changed or deleted' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO s FROM "salary_sheets" WHERE "id" = NEW."sheetId" FOR UPDATE;
  IF NOT FOUND OR s."status" <> 'POSTED' THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: only a posted salary sheet can be reversed' USING ERRCODE = 'check_violation';
  END IF;
  -- P3 / C2: once any payment was recorded on the sheet, never a whole-sheet reversal.
  IF EXISTS (SELECT 1 FROM "salary_payments" p JOIN "salary_sheet_lines" l ON l."id" = p."sheetLineId" WHERE l."sheetId" = s."id") THEN
    RAISE EXCEPTION 'DMS_SALARY_SHEET_PAID: this sheet has had a payment, so it cannot be reversed as a whole; correct it with an adjustment in a later month'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT dms_approver_can(NEW."createdById", 'salary', 'APPROVE') THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: reversing a salary sheet needs salary:APPROVE' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."journalEntryId" IS NULL OR NOT EXISTS (
       SELECT 1 FROM "journal_entries" WHERE "id" = NEW."journalEntryId" AND "reversalOfId" = s."journalEntryId" AND "source" = 'REVERSAL') THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a salary sheet is reversed by the reversal of its own journal' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "totalDebit" INTO v_total FROM "journal_entries" WHERE "id" = s."journalEntryId";
  IF NEW."approvalId" IS NULL THEN
    IF v_total > dms_approval_threshold() THEN
      RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: reversing this salary sheet needs an independent approval' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."createdById" = s."approvedById" THEN
      RAISE EXCEPTION 'DMS_REVERSAL_INVALID: the user whose approval posted this salary sheet cannot reverse it directly' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NOT dms_approval_ok(NEW."approvalId", 'SALARY_SHEET_REVERSAL', ARRAY[s."id"], false) THEN
    RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: the salary sheet reversal has no approved request' USING ERRCODE = 'check_violation';
  END IF;
  NEW."createdAt" := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "salary_sheet_reversals_guard" BEFORE INSERT OR UPDATE OR DELETE ON "salary_sheet_reversals"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_salary_sheet_reversal();

-- At COMMIT the reversed sheet carries the REVERSED status (S8: a new sheet may then be generated for the month).
CREATE OR REPLACE FUNCTION dms_check_salary_sheet_reversal() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "salary_sheets" WHERE "id" = NEW."sheetId" AND "status" = 'REVERSED') THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a salary sheet reversal marks its sheet reversed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "salary_sheet_reversals_check"
  AFTER INSERT ON "salary_sheet_reversals"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_salary_sheet_reversal();

-- ---------- 12. Payment reversal document (S9, S10, P5, Q1, Q3; C3) ----------------------------------------------
-- salary:APPROVE and a reason; never by the payment's recorder (P5) nor by the paid employee's own login (Q3) —
-- directly or by recording an approved request. At or below the threshold a direct reversal; above it an approved
-- SALARY_PAYMENT_REVERSAL request for this payment, used once, requester ≠ approver, decided neither by the
-- recorder nor by the payee's login (the recorder may be the requester, Q1).
CREATE OR REPLACE FUNCTION dms_guard_salary_payment_reversal() RETURNS trigger AS $$
DECLARE p RECORD; a RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: salary payment reversals are never changed or deleted' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO p FROM "salary_payments" WHERE "id" = NEW."paymentId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: salary payment not found' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM "salary_sheet_lines" WHERE "id" = p."sheetLineId" FOR UPDATE;
  IF NOT dms_approver_can(NEW."createdById", 'salary', 'APPROVE') THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: reversing a salary payment needs salary:APPROVE' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."createdById" = p."createdById" THEN
    RAISE EXCEPTION 'DMS_SALARY_RECORDER: the user who recorded this salary payment cannot reverse it; another user must (P5)' USING ERRCODE = 'check_violation';
  END IF;
  IF dms_employee_of_user(NEW."createdById") = p."employeeId" THEN
    RAISE EXCEPTION 'DMS_SALARY_OWN_PAYMENT: this payment is the user''s own salary, so another user must reverse it (Q3)' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "journal_entries" WHERE "id" = NEW."journalEntryId" AND "reversalOfId" = p."journalEntryId" AND "source" = 'REVERSAL') THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a salary payment is reversed by the reversal of its own journal' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."approvalId" IS NULL THEN
    IF p."amount" > dms_approval_threshold() THEN
      RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: reversing this salary payment needs an independent approval' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    SELECT * INTO a FROM "approval_requests" WHERE "id" = NEW."approvalId";
    IF NOT dms_approval_ok(NEW."approvalId", 'SALARY_PAYMENT_REVERSAL', ARRAY[p."id"], false)
       OR a."decidedById" = p."createdById" OR dms_employee_of_user(a."decidedById") IS NOT DISTINCT FROM p."employeeId" THEN
      RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: the salary payment reversal has no approved request from an independent approver' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  NEW."createdAt" := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "salary_payment_reversals_guard" BEFORE INSERT OR UPDATE OR DELETE ON "salary_payment_reversals"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_salary_payment_reversal();

-- ---------- 13. Salary journals (S1 accounts; §5.5, §5.6, §5.8) -------------------------------------------------
-- A salary entry: source SALARY or SALARY_PAYMENT, or the REVERSAL of one (used by masking, §4.6).
CREATE OR REPLACE FUNCTION dms_is_salary_entry(p_entry TEXT) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM "journal_entries" e LEFT JOIN "journal_entries" o ON o."id" = e."reversalOfId"
     WHERE e."id" = p_entry
       AND (e."source" IN ('SALARY', 'SALARY_PAYMENT') OR (e."source" = 'REVERSAL' AND o."source" IN ('SALARY', 'SALARY_PAYMENT'))))
$$ LANGUAGE sql STABLE;

-- At COMMIT: every line of a salary entry names the employee, and 2410 is posted only by salary entries, always
-- naming the employee (opening balances, vouchers, expenses, income and every other source are refused).
CREATE OR REPLACE FUNCTION dms_check_salary_line() RETURNS trigger AS $$
DECLARE v_key TEXT; v_salary BOOLEAN;
BEGIN
  SELECT "systemKey" INTO v_key FROM "chart_of_accounts" WHERE "id" = NEW."accountId";
  v_salary := dms_is_salary_entry(NEW."journalEntryId");
  IF v_salary AND NEW."employeeId" IS NULL THEN
    RAISE EXCEPTION 'DMS_ACCOUNT_RESTRICTED: every line of a salary journal must name the employee' USING ERRCODE = 'check_violation';
  END IF;
  IF v_key = 'PAYROLL_PAYABLE' THEN
    IF NEW."employeeId" IS NULL THEN
      RAISE EXCEPTION 'DMS_ACCOUNT_RESTRICTED: a line on Salaries Payable (Payroll) must name the employee' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT v_salary THEN
      RAISE EXCEPTION 'DMS_ACCOUNT_RESTRICTED: Salaries Payable (Payroll) is posted only by salary sheets, salary payments and their reversals'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "jel_salary_lines"
  AFTER INSERT ON "journal_entry_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_salary_line();

-- At COMMIT: a SALARY / SALARY_PAYMENT entry is recorded by its sheet / payment, and the REVERSAL of one only by
-- its sheet / payment reversal document (no raw reversal).
CREATE OR REPLACE FUNCTION dms_check_salary_entry_document() RETURNS trigger AS $$
DECLARE v_orig TEXT; v_ok BOOLEAN;
BEGIN
  IF NEW."source" = 'SALARY' THEN
    v_ok := EXISTS (SELECT 1 FROM "salary_sheets" WHERE "journalEntryId" = NEW."id" AND "id" = NEW."sourceId");
  ELSIF NEW."source" = 'SALARY_PAYMENT' THEN
    v_ok := EXISTS (SELECT 1 FROM "salary_payments" WHERE "journalEntryId" = NEW."id" AND "id" = NEW."sourceId");
  ELSIF NEW."source" = 'REVERSAL' AND NEW."reversalOfId" IS NOT NULL THEN
    SELECT "source"::text INTO v_orig FROM "journal_entries" WHERE "id" = NEW."reversalOfId";
    IF v_orig = 'SALARY' THEN
      v_ok := EXISTS (SELECT 1 FROM "salary_sheet_reversals" WHERE "journalEntryId" = NEW."id");
    ELSIF v_orig = 'SALARY_PAYMENT' THEN
      v_ok := EXISTS (SELECT 1 FROM "salary_payment_reversals" WHERE "journalEntryId" = NEW."id");
    ELSE
      RETURN NULL;
    END IF;
  ELSE
    RETURN NULL;
  END IF;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a salary journal is recorded only by its salary sheet, payment or reversal document' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "jes_salary_document"
  AFTER INSERT ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_salary_entry_document();

-- Vouchers, expenses and income may not use 2410 either (as migration 20261219000100, with PAYROLL_PAYABLE added;
-- the rest of the body unchanged).
CREATE OR REPLACE FUNCTION dms_check_accounting_doc_line() RETURNS trigger AS $$
DECLARE v_kind TEXT; v_vtype TEXT; v_key TEXT; v_name TEXT;
BEGIN
  SELECT d.kind, d.voucher_type INTO v_kind, v_vtype FROM dms_accounting_doc_of(NEW."journalEntryId") d;
  IF v_kind IS NULL THEN RETURN NULL; END IF;
  SELECT "systemKey", "name" INTO v_key, v_name FROM "chart_of_accounts" WHERE "id" = NEW."accountId";
  IF v_key IS NULL THEN RETURN NULL; END IF;
  IF v_key IN ('INVENTORY', 'SR_RECEIVABLE', 'COMMISSION_PAYABLE', 'RETAINED_EARNINGS', 'COGS', 'ROUNDING', 'PAYROLL_PAYABLE') THEN
    RAISE EXCEPTION 'DMS_ACCOUNT_RESTRICTED: % cannot be used in vouchers, expenses or income', v_name USING ERRCODE = 'check_violation';
  END IF;
  IF v_key IN ('AR', 'AP', 'OPENING_EQUITY', 'SALES_WHOLESALE', 'SALES_RETAIL', 'SALES_RETURNS', 'SALES_DISCOUNT') THEN
    IF v_vtype IS DISTINCT FROM 'JOURNAL' THEN
      RAISE EXCEPTION 'DMS_ACCOUNT_RESTRICTED: % can be used only in a journal voucher', v_name USING ERRCODE = 'check_violation';
    END IF;
    IF v_key = 'AR' AND NEW."customerId" IS NULL THEN
      RAISE EXCEPTION 'DMS_ACCOUNT_RESTRICTED: a line on % must name the customer', v_name USING ERRCODE = 'check_violation';
    END IF;
    IF v_key = 'AP' AND NEW."supplierId" IS NULL THEN
      RAISE EXCEPTION 'DMS_ACCOUNT_RESTRICTED: a line on % must name the supplier', v_name USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

-- ---------- 14. Who may decide (mirror of canDecide in src/server/modules/approvals/service.ts; plan §4.5.1) -----
-- Identical to migration 20261220000500 except for the salary types:
--   SALARY_SHEET and SALARY_SHEET_REVERSAL: salary:APPROVE (O1: the sheet's original poster may decide another
--     user's reversal request; maker ≠ checker is the approval trigger's rule for every type);
--   SALARY_PAYMENT_REVERSAL: salary:APPROVE and, for a real request (an entity id), the request is for a salary
--     payment that the decider neither recorded (P5, Q1) nor is paid by (Q3). Called without an entity id (the
--     type-level comparison with canDecide) only the permission applies.
CREATE OR REPLACE FUNCTION dms_may_decide(p_user TEXT, p_type TEXT, p_entity TEXT, p_entity_id TEXT) RETURNS BOOLEAN AS $$
  SELECT dms_approver_can(p_user, 'approvals', 'APPROVE') AND CASE
    WHEN p_type = 'BACKDATED_STOCK' THEN dms_approver_can(p_user, 'settings', 'APPROVE')
    WHEN p_type IN ('OPENING_BALANCE_IMPORT', 'JOURNAL_VOUCHER', 'REVERSAL') THEN dms_approver_can(p_user, 'accounting', 'APPROVE')
    WHEN p_type IN ('PERIOD_UNLOCK', 'YEAR_END_CLOSE') THEN dms_is_admin_user(p_user) AND dms_approver_can(p_user, 'accounting', 'APPROVE')
    WHEN p_type IN ('PRICE_BELOW_COST', 'CREDIT_LIMIT_OVERRIDE') THEN dms_approver_can(p_user, 'sales', 'APPROVE')
    -- An adjustment raised by a physical count also needs stock:APPROVE, from someone other than the counter.
    WHEN p_type = 'STOCK_ADJUSTMENT' AND p_entity = 'StockAdjustment' THEN NOT EXISTS (
      SELECT 1 FROM "stock_counts" c WHERE c."adjustmentId" = p_entity_id
        AND (c."createdById" = p_user OR NOT dms_approver_can(p_user, 'stock', 'APPROVE')))
    WHEN p_type IN ('COMMISSION_STATEMENT', 'SR_SHORTAGE_WRITE_OFF', 'COMMISSION_OFFSET', 'SR_DEPOSIT_REVERSAL', 'FIELD_COLLECTION_REVERSAL',
                    'SR_WRITE_OFF_REVERSAL', 'COMMISSION_OFFSET_REVERSAL')
      THEN dms_approver_can(p_user, 'sr', 'APPROVE') AND dms_approver_can(p_user, 'accounting', 'APPROVE')
    WHEN p_type IN ('SALARY_SHEET', 'SALARY_SHEET_REVERSAL') THEN dms_approver_can(p_user, 'salary', 'APPROVE')
    WHEN p_type = 'SALARY_PAYMENT_REVERSAL' THEN dms_approver_can(p_user, 'salary', 'APPROVE') AND (
      p_entity_id IS NULL OR (p_entity = 'SalaryPayment' AND EXISTS (
        SELECT 1 FROM "salary_payments" sp WHERE sp."id" = p_entity_id AND sp."createdById" <> p_user
           AND dms_employee_of_user(p_user) IS DISTINCT FROM sp."employeeId")))
    ELSE true
  END
$$ LANGUAGE sql STABLE;

-- ---------- 15. No TRUNCATE (as migration 20261219000900) -------------------------------------------------------
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "employees" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "employee_salary_structures" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "employee_salary_structure_components" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "salary_sheets" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "salary_sheet_editors" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "salary_sheet_lines" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "salary_sheet_line_components" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "salary_payments" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "salary_sheet_reversals" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "salary_payment_reversals" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
