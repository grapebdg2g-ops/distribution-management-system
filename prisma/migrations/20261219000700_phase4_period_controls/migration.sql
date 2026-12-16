-- =============================================================================
-- Phase 4 (Accounting), step 9: period lock, unlock and year-end close — database rules.
-- Owner decisions D2, D13, D14, D15; C4, C6; owner's Step 9 safety requirements (16-12-2026).
-- Forward-only: replaces functions of migrations 20261219000100 / 20261219000300 and adds one table.
--
--   * dms_fy_blockers(): the drafts and pending approvals dated inside a year up to a date. The lock
--     refuses to move forward over any of them (C4) and a year closes only with none (C6). The
--     application lists the same rows from this function, so the screen and the database agree.
--   * Lock forward: only by a user whose role holds accounting:APPROVE, inside the year, not after
--     today, and over no blocker.
--   * Lock back (unlock): only with an approved PERIOD_UNLOCK request (two different system Admin /
--     Super Admin users, for exactly that date), each approval applied once (financial_year_unlocks).
--   * Postings read the year row FOR SHARE, so a posting and a lock change never interleave: a lock
--     waits for postings in flight, and a posting started after the lock sees it.
--   * A closed year takes no new entry and no reversal of its entries; its closing entry exists only
--     with the approved close, and at COMMIT the year's income and expense accounts and Drawings must
--     be zero.
--   * Unlock and close requests: raised by a system Admin / Super Admin, decided by another, and
--     unchangeable once decided.
-- =============================================================================

-- ---------- Blockers: drafts and pending approvals in a year up to a date ----
CREATE OR REPLACE FUNCTION dms_fy_blockers(p_fy TEXT, p_through DATE)
RETURNS TABLE (kind TEXT, ref TEXT, doc_date DATE, entity TEXT, entity_id TEXT) AS $$
  WITH fy AS (SELECT f."startDate" AS fy_start FROM "financial_years" f WHERE f."id" = p_fy)
  SELECT 'Draft purchase', d."purchaseNo", d."date", 'Purchase', d."id" FROM "purchases" d, fy
    WHERE d."status" = 'DRAFT' AND d."date" BETWEEN fy.fy_start AND p_through
  UNION ALL
  SELECT 'Draft purchase return', d."returnNo", d."date", 'PurchaseReturn', d."id" FROM "purchase_returns" d, fy
    WHERE d."status" = 'DRAFT' AND d."date" BETWEEN fy.fy_start AND p_through
  UNION ALL
  SELECT 'Draft sale', d."invoiceNo", d."date", 'Sale', d."id" FROM "sales" d, fy
    WHERE d."status" = 'DRAFT' AND d."date" BETWEEN fy.fy_start AND p_through
  UNION ALL
  SELECT 'Draft sales return', d."returnNo", d."date", 'SalesReturn', d."id" FROM "sales_returns" d, fy
    WHERE d."status" = 'DRAFT' AND d."date" BETWEEN fy.fy_start AND p_through
  UNION ALL
  SELECT 'Draft stock adjustment', d."adjustmentNo", d."date", 'StockAdjustment', d."id" FROM "stock_adjustments" d, fy
    WHERE d."status" = 'DRAFT' AND d."date" BETWEEN fy.fy_start AND p_through
  UNION ALL
  SELECT 'Draft stock count', d."countNo", d."date", 'StockCount', d."id" FROM "stock_counts" d, fy
    WHERE d."status" = 'DRAFT' AND d."date" BETWEEN fy.fy_start AND p_through
  UNION ALL
  SELECT CASE WHEN d."status" = 'DRAFT' THEN 'Draft voucher' ELSE 'Voucher waiting for approval' END,
         COALESCE(d."voucherNo", 'draft'), d."date", 'Voucher', d."id" FROM "transactions" d, fy
    WHERE d."status" IN ('DRAFT', 'PENDING_APPROVAL') AND d."date" BETWEEN fy.fy_start AND p_through
  UNION ALL
  -- Opening imports waiting for approval, by the date they will post on.
  SELECT 'Opening import waiting for approval', j."fileName", (j."rows" ->> 'date')::date, 'ImportJob', j."id"
    FROM "approval_requests" a JOIN "import_jobs" j ON j."id" = a."entityId", fy
    WHERE a."status" = 'PENDING' AND a."entity" = 'ImportJob' AND (j."rows" ->> 'date') IS NOT NULL
      AND (j."rows" ->> 'date')::date BETWEEN fy.fy_start AND p_through
  UNION ALL
  -- Reversals waiting for approval, by the date of the document they reverse (D8 may post them there).
  SELECT 'Reversal waiting for approval', e."entryNo", e."date", a."entity", a."entityId"
    FROM "approval_requests" a
    JOIN "journal_entries" e ON e."id" = CASE a."entity"
      WHEN 'JournalEntry' THEN a."entityId"
      WHEN 'Voucher' THEN (SELECT v."journalEntryId" FROM "transactions" v WHERE v."id" = a."entityId")
      WHEN 'Expense' THEN (SELECT x."journalEntryId" FROM "expenses" x WHERE x."id" = a."entityId")
      WHEN 'Income' THEN (SELECT i."journalEntryId" FROM "incomes" i WHERE i."id" = a."entityId")
    END, fy
    WHERE a."status" = 'PENDING' AND a."type" = 'REVERSAL' AND e."date" BETWEEN fy.fy_start AND p_through
  UNION ALL
  -- An unlock or close request on this year waiting for a decision.
  SELECT CASE a."type" WHEN 'PERIOD_UNLOCK' THEN 'Unlock request waiting for approval' ELSE 'Close request waiting for approval' END,
         a."id", NULL::date, 'FinancialYear', a."entityId"
    FROM "approval_requests" a
    WHERE a."status" = 'PENDING' AND a."entity" = 'FinancialYear' AND a."entityId" = p_fy;
$$ LANGUAGE sql STABLE;

-- The user's role holds the permission (roles are fixed by code; see dms_guard_role).
CREATE OR REPLACE FUNCTION dms_user_can(p_user TEXT, p_module TEXT, p_action TEXT) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM "users" u
      JOIN "role_permissions" rp ON rp."roleId" = u."roleId"
      JOIN "permissions" p ON p."id" = rp."permissionId"
    WHERE u."id" = p_user AND p."module" = p_module AND p."action"::text = p_action);
$$ LANGUAGE sql STABLE;

-- ---------- Each approved unlock is applied once ------------------------------
CREATE TABLE "financial_year_unlocks" (
    "approvalId" TEXT NOT NULL,
    "financialYearId" TEXT NOT NULL,
    "fromDate" DATE NOT NULL,
    "toDate" DATE,
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "financial_year_unlocks_pkey" PRIMARY KEY ("approvalId")
);
CREATE INDEX "financial_year_unlocks_financialYearId_idx" ON "financial_year_unlocks"("financialYearId");
ALTER TABLE "financial_year_unlocks" ADD CONSTRAINT "financial_year_unlocks_approvalId_fkey"
  FOREIGN KEY ("approvalId") REFERENCES "approval_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_year_unlocks" ADD CONSTRAINT "financial_year_unlocks_financialYearId_fkey"
  FOREIGN KEY ("financialYearId") REFERENCES "financial_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION dms_unlocks_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'DMS_IMMUTABLE: the record of an applied unlock cannot be changed or deleted';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "fy_unlocks_immutable" BEFORE UPDATE OR DELETE ON "financial_year_unlocks"
  FOR EACH ROW EXECUTE FUNCTION dms_unlocks_immutable();

-- ---------- Financial years: lock, unlock, close (replaces migration 000300) --
CREATE OR REPLACE FUNCTION dms_guard_financial_year() RETURNS trigger AS $$
DECLARE v_today DATE := (now() AT TIME ZONE 'Asia/Dhaka')::date; v_blocker RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."isClosed" OR OLD."lockedThrough" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_FY_PROTECTED: a locked or closed financial year cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."isClosed" OR NEW."lockedThrough" IS NOT NULL OR NEW."closeApprovalId" IS NOT NULL OR NEW."lastUnlockApprovalId" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_FY_PROTECTED: a new financial year starts open and unlocked' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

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

  IF OLD."lockedThrough" IS NOT NULL AND (NEW."lockedThrough" IS NULL OR NEW."lockedThrough" < OLD."lockedThrough") THEN
    -- Lock moved back: a fresh approved unlock by two Admin / Super Admin users, for exactly this
    -- date, applied once.
    IF NEW."lastUnlockApprovalId" IS NOT DISTINCT FROM OLD."lastUnlockApprovalId"
       OR NOT dms_approval_ok(NEW."lastUnlockApprovalId", 'PERIOD_UNLOCK', ARRAY[NEW."id"], true)
       OR NOT EXISTS (SELECT 1 FROM "approval_requests" WHERE "id" = NEW."lastUnlockApprovalId"
                        AND ("payload" ->> 'lockedThrough') IS NOT DISTINCT FROM to_char(NEW."lockedThrough", 'YYYY-MM-DD'))
       OR EXISTS (SELECT 1 FROM "financial_year_unlocks" WHERE "approvalId" = NEW."lastUnlockApprovalId") THEN
      RAISE EXCEPTION 'DMS_ADMIN_ONLY: moving the lock date back needs an unlock request approved by a second Admin or Super Admin'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."lockedThrough" IS NOT NULL AND NEW."lockedThrough" < NEW."startDate" THEN
      RAISE EXCEPTION 'DMS_FY_PROTECTED: the lock date must be inside the financial year' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO "financial_year_unlocks" ("approvalId", "financialYearId", "fromDate", "toDate")
      VALUES (NEW."lastUnlockApprovalId", NEW."id", OLD."lockedThrough", NEW."lockedThrough");
    NEW."lockedAt" := now();
  ELSIF NEW."lastUnlockApprovalId" IS DISTINCT FROM OLD."lastUnlockApprovalId" THEN
    RAISE EXCEPTION 'DMS_FY_PROTECTED: an unlock approval is used only to move the lock date back' USING ERRCODE = 'check_violation';
  END IF;

  -- Lock moved forward: by an accounting approver, inside the year, not after today, over no draft
  -- or pending approval (C4).
  IF NEW."lockedThrough" IS NOT NULL AND (OLD."lockedThrough" IS NULL OR NEW."lockedThrough" > OLD."lockedThrough") THEN
    IF NEW."lockedThrough" < NEW."startDate" OR NEW."lockedThrough" > NEW."endDate" OR NEW."lockedThrough" > v_today
       OR NEW."lockedById" IS NULL THEN
      RAISE EXCEPTION 'DMS_FY_PROTECTED: the lock date must be inside the financial year and not after today' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT dms_user_can(NEW."lockedById", 'accounting', 'APPROVE') THEN
      RAISE EXCEPTION 'DMS_FORBIDDEN: locking the books needs the accounting approve permission' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO v_blocker FROM dms_fy_blockers(NEW."id", NEW."lockedThrough") LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'DMS_LOCK_BLOCKED: % % is dated on or before the lock date; post, delete or decide it first', v_blocker.kind, v_blocker.ref
        USING ERRCODE = 'check_violation';
    END IF;
    NEW."lockedAt" := now();
  ELSIF NEW."lockedById" IS DISTINCT FROM OLD."lockedById" AND NEW."lockedThrough" IS NOT DISTINCT FROM OLD."lockedThrough" THEN
    RAISE EXCEPTION 'DMS_FY_PROTECTED: the lock details change only with the lock date' USING ERRCODE = 'check_violation';
  END IF;

  -- Close: only with an approved YEAR_END_CLOSE by two Admin / Super Admin users, locked through the
  -- last day, with nothing pending. The closing entry and the zero balances are checked at COMMIT.
  IF NEW."isClosed" THEN
    IF NOT dms_approval_ok(NEW."closeApprovalId", 'YEAR_END_CLOSE', ARRAY[NEW."id"], true)
       OR NEW."lockedThrough" IS DISTINCT FROM NEW."endDate" OR NEW."closedAt" IS NULL OR NEW."closedById" IS NULL THEN
      RAISE EXCEPTION 'DMS_ADMIN_ONLY: a financial year closes only through a close request approved by a second Admin or Super Admin'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO v_blocker FROM dms_fy_blockers(NEW."id", NEW."endDate") LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'DMS_LOCK_BLOCKED: % % is still open in this year', v_blocker.kind, v_blocker.ref USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."closeApprovalId" IS NOT NULL OR NEW."closedAt" IS NOT NULL OR NEW."closedById" IS NOT NULL THEN
    RAISE EXCEPTION 'DMS_FY_PROTECTED: close details are set only when the year closes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- At COMMIT of a close: the closing entry is the approved one, and the year's income / expense
-- accounts and Drawings stand at zero (D15).
CREATE OR REPLACE FUNCTION dms_check_year_closed() RETURNS trigger AS $$
DECLARE v_bad TEXT;
BEGIN
  IF NOT (NEW."isClosed" AND NOT OLD."isClosed") THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM "journal_entries" WHERE "financialYearId" = NEW."id" AND "source" = 'YEAR_END_CLOSE'
               AND "approvalRequestId" IS DISTINCT FROM NEW."closeApprovalId") THEN
    RAISE EXCEPTION 'DMS_ADMIN_ONLY: the closing entry must carry the approval that closed the year' USING ERRCODE = 'check_violation';
  END IF;
  SELECT c."code" || ' ' || c."name" INTO v_bad
    FROM "journal_entry_lines" l
    JOIN "journal_entries" e ON e."id" = l."journalEntryId"
    JOIN "chart_of_accounts" c ON c."id" = l."accountId"
    WHERE c."type" IN ('INCOME', 'EXPENSE') AND e."date" BETWEEN NEW."startDate" AND NEW."endDate"
    GROUP BY c."id", c."code", c."name" HAVING SUM(l."debit" - l."credit") <> 0 LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'DMS_CLOSE_INCOMPLETE: % still has a balance for the year', v_bad USING ERRCODE = 'check_violation';
  END IF;
  SELECT c."code" || ' ' || c."name" INTO v_bad
    FROM "journal_entry_lines" l
    JOIN "journal_entries" e ON e."id" = l."journalEntryId"
    JOIN "chart_of_accounts" c ON c."id" = l."accountId"
    WHERE c."systemKey" = 'DRAWINGS' AND e."date" <= NEW."endDate"
    GROUP BY c."id", c."code", c."name" HAVING SUM(l."debit" - l."credit") <> 0;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'DMS_CLOSE_INCOMPLETE: % must be moved to Capital before the year closes', v_bad USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "fy_close_complete" AFTER UPDATE ON "financial_years"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_year_closed();

-- ---------- Postings: wait for a lock change in flight; nothing in a closed year
CREATE OR REPLACE FUNCTION dms_check_period_lock_entry() RETURNS trigger AS $$
DECLARE fy RECORD;
BEGIN
  SELECT "name", "isClosed", "lockedThrough", "endDate" INTO fy FROM "financial_years" WHERE "id" = NEW."financialYearId" FOR SHARE;
  IF fy."isClosed" THEN
    RAISE EXCEPTION 'DMS_PERIOD_LOCKED: financial year % is closed. Use a later date.', fy."name" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."source" = 'YEAR_END_CLOSE' THEN
    -- The closing entry: on the last day of a year locked through that day; its approval and the
    -- close itself are checked at COMMIT (je_approval_required, fy_close_complete, je_close_with_year).
    IF NEW."date" <> fy."endDate" OR fy."lockedThrough" IS DISTINCT FROM fy."endDate" THEN
      RAISE EXCEPTION 'DMS_FY_PROTECTED: the closing entry is dated the last day of a year locked through that day' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF fy."lockedThrough" IS NOT NULL AND NEW."date" <= fy."lockedThrough" THEN
    RAISE EXCEPTION 'DMS_PERIOD_LOCKED: the books are locked through %. Use a later date.', to_char(fy."lockedThrough", 'DD-MM-YYYY')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- The closing entry commits only together with the close of its year.
CREATE OR REPLACE FUNCTION dms_check_close_entry_with_year() RETURNS trigger AS $$
BEGIN
  IF NEW."source" = 'YEAR_END_CLOSE' AND NOT EXISTS (
       SELECT 1 FROM "financial_years" WHERE "id" = NEW."financialYearId" AND "isClosed" AND "closeApprovalId" = NEW."approvalRequestId") THEN
    RAISE EXCEPTION 'DMS_ADMIN_ONLY: a closing entry posts only together with the approved close of its year' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "je_close_with_year" AFTER INSERT ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_close_entry_with_year();

CREATE OR REPLACE FUNCTION dms_check_period_lock_stock() RETURNS trigger AS $$
DECLARE fy RECORD;
BEGIN
  SELECT "name", "isClosed", "lockedThrough" INTO fy FROM "financial_years"
    WHERE NEW."movementDate" BETWEEN "startDate" AND "endDate" FOR SHARE;
  IF fy."isClosed" THEN
    RAISE EXCEPTION 'DMS_PERIOD_LOCKED: financial year % is closed. Use a later date.', fy."name" USING ERRCODE = 'check_violation';
  END IF;
  IF fy."lockedThrough" IS NOT NULL AND NEW."movementDate" <= fy."lockedThrough" THEN
    RAISE EXCEPTION 'DMS_PERIOD_LOCKED: the books are locked through %. Use a later date.', to_char(fy."lockedThrough", 'DD-MM-YYYY')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- ---------- Journal entries: no reversal of an entry in a closed year ---------
CREATE OR REPLACE FUNCTION dms_guard_journal_entry() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: journal entries cannot be deleted';
  END IF;
  IF NEW."status" = 'REVERSED' AND OLD."status" = 'POSTED'
     AND NEW."entryNo" = OLD."entryNo" AND NEW."date" = OLD."date"
     AND NEW."totalDebit" = OLD."totalDebit" AND NEW."totalCredit" = OLD."totalCredit"
     AND NEW."source" = OLD."source" AND NEW."sourceId" IS NOT DISTINCT FROM OLD."sourceId"
     AND NEW."financialYearId" = OLD."financialYearId"
     AND NEW."reversalOfId" IS NOT DISTINCT FROM OLD."reversalOfId"
     AND NEW."approvalRequestId" IS NOT DISTINCT FROM OLD."approvalRequestId" THEN
    IF EXISTS (SELECT 1 FROM "financial_years" WHERE "id" = OLD."financialYearId" AND "isClosed") THEN
      RAISE EXCEPTION 'DMS_PERIOD_LOCKED: % belongs to a closed financial year and cannot be reversed', OLD."entryNo"
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'DMS_IMMUTABLE: posted journal entries cannot be modified';
END $$ LANGUAGE plpgsql;

-- ---------- Unlock and close requests ----------------------------------------
CREATE OR REPLACE FUNCTION dms_guard_period_request() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."type" IN ('PERIOD_UNLOCK', 'YEAR_END_CLOSE') THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: unlock and close requests cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."type" IN ('PERIOD_UNLOCK', 'YEAR_END_CLOSE') AND (NEW."status" <> 'PENDING' OR NEW."entity" <> 'FinancialYear'
         OR NOT dms_is_admin_user(NEW."requestedById")) THEN
      RAISE EXCEPTION 'DMS_ADMIN_ONLY: only an Admin or Super Admin can ask to unlock or close a financial year' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."type" NOT IN ('PERIOD_UNLOCK', 'YEAR_END_CLOSE') AND NEW."type" NOT IN ('PERIOD_UNLOCK', 'YEAR_END_CLOSE') THEN
    RETURN NEW;
  END IF;
  IF OLD."status" <> 'PENDING' OR NEW."type" <> OLD."type" OR NEW."entity" <> OLD."entity" OR NEW."entityId" <> OLD."entityId"
     OR NEW."requestedById" <> OLD."requestedById" OR NEW."payload"::text IS DISTINCT FROM OLD."payload"::text THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a decided unlock or close request cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" IN ('APPROVED', 'REJECTED') AND (NEW."decidedById" IS NULL OR NEW."decidedById" = NEW."requestedById"
       OR NOT dms_is_admin_user(NEW."decidedById") OR NEW."decidedAt" IS NULL) THEN
    RAISE EXCEPTION 'DMS_ADMIN_ONLY: a second Admin or Super Admin must decide an unlock or close request' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "approval_period_request_guard" BEFORE INSERT OR UPDATE OR DELETE ON "approval_requests"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_period_request();

-- ---------- Party opening balance copy: always the ledger (tightens migration 000600) ----------
-- Review of 000600 for Step 9: once a reversal had cleared the copy (no date), the guard of
-- 20261217000400 no longer applied, so a hand edit could set a figure with no journal behind it.
-- Now every change of the informational copy on customers / suppliers must equal the party's live
-- OPENING_BALANCE lines (amount and date), or zero with no date when there are none. Only the opening
-- import (after posting) and the opening reversal (after reversing) write it, and both match.
CREATE OR REPLACE FUNCTION dms_guard_party_opening_balance() RETURNS trigger AS $$
DECLARE v_amount NUMERIC(18, 2); v_date DATE;
BEGIN
  IF NEW."openingBalance" IS NOT DISTINCT FROM OLD."openingBalance" AND NEW."openingBalanceDate" IS NOT DISTINCT FROM OLD."openingBalanceDate" THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'customers' THEN
    SELECT COALESCE(SUM(l."debit" - l."credit"), 0), MIN(e."date") INTO v_amount, v_date
      FROM "journal_entry_lines" l JOIN "journal_entries" e ON e."id" = l."journalEntryId"
     WHERE l."customerId" = NEW."id" AND e."source" = 'OPENING_BALANCE' AND e."status" = 'POSTED' AND e."reversalOfId" IS NULL;
  ELSE
    SELECT COALESCE(SUM(l."credit" - l."debit"), 0), MIN(e."date") INTO v_amount, v_date
      FROM "journal_entry_lines" l JOIN "journal_entries" e ON e."id" = l."journalEntryId"
     WHERE l."supplierId" = NEW."id" AND e."source" = 'OPENING_BALANCE' AND e."status" = 'POSTED' AND e."reversalOfId" IS NULL;
  END IF;
  IF NEW."openingBalance" = v_amount AND NEW."openingBalanceDate" IS NOT DISTINCT FROM v_date THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'DMS_OPENING_BALANCE_POSTED: the opening balance of % is set only by an approved opening import and corrected only by reversal', TG_TABLE_NAME
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
