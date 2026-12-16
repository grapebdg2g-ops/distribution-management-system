-- =============================================================================
-- Phase 4 (Accounting), migration B: vouchers with drafts and approval, expense / income
-- reversal fields, and the database rules for Phase 4 accounting documents
-- (docs/PHASE4_PLAN.md: D1, D5, D7, D9, D10, C1, C2, C3).
--
-- The tables changed here ("transactions", "expenses", "incomes") are empty on every
-- installation: no earlier code writes them, so no data is back-filled.
-- =============================================================================

-- AlterTable
ALTER TABLE "expenses" ADD COLUMN     "reversalApprovalId" TEXT,
ADD COLUMN     "reversalEntryId" TEXT,
ADD COLUMN     "reversalReason" TEXT,
ADD COLUMN     "reversedAt" TIMESTAMP(3),
ADD COLUMN     "reversedById" TEXT;

-- AlterTable
ALTER TABLE "financial_years" ADD COLUMN     "closeApprovalId" TEXT,
ADD COLUMN     "closedById" TEXT,
ADD COLUMN     "lastUnlockApprovalId" TEXT,
ADD COLUMN     "lockedAt" TIMESTAMP(3),
ADD COLUMN     "lockedById" TEXT,
ADD COLUMN     "lockedThrough" DATE;

-- AlterTable
ALTER TABLE "incomes" ADD COLUMN     "reversalApprovalId" TEXT,
ADD COLUMN     "reversalEntryId" TEXT,
ADD COLUMN     "reversalReason" TEXT,
ADD COLUMN     "reversedAt" TIMESTAMP(3),
ADD COLUMN     "reversedById" TEXT;

-- AlterTable
ALTER TABLE "journal_entries" ADD COLUMN     "approvalRequestId" TEXT;

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "approvalRequestId" TEXT,
ADD COLUMN     "postedAt" TIMESTAMP(3),
ADD COLUMN     "postedById" TEXT,
ADD COLUMN     "reversalApprovalId" TEXT,
ADD COLUMN     "reversalEntryId" TEXT,
ADD COLUMN     "reversalReason" TEXT,
ADD COLUMN     "reversedAt" TIMESTAMP(3),
ADD COLUMN     "reversedById" TEXT,
ADD COLUMN     "status" "VoucherStatus" NOT NULL DEFAULT 'DRAFT',
ADD COLUMN     "submittedAt" TIMESTAMP(3),
ADD COLUMN     "submittedById" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ALTER COLUMN "voucherNo" DROP NOT NULL,
ALTER COLUMN "journalEntryId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "voucher_lines" (
    "id" TEXT NOT NULL,
    "voucherId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "accountId" TEXT NOT NULL,
    "debit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "credit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "customerId" TEXT,
    "supplierId" TEXT,
    "memo" TEXT,

    CONSTRAINT "voucher_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "voucher_lines_accountId_idx" ON "voucher_lines"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "voucher_lines_voucherId_lineNo_key" ON "voucher_lines"("voucherId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_reversalEntryId_key" ON "expenses"("reversalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_reversalApprovalId_key" ON "expenses"("reversalApprovalId");

-- CreateIndex
CREATE UNIQUE INDEX "financial_years_lastUnlockApprovalId_key" ON "financial_years"("lastUnlockApprovalId");

-- CreateIndex
CREATE UNIQUE INDEX "financial_years_closeApprovalId_key" ON "financial_years"("closeApprovalId");

-- CreateIndex
CREATE UNIQUE INDEX "incomes_reversalEntryId_key" ON "incomes"("reversalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "incomes_reversalApprovalId_key" ON "incomes"("reversalApprovalId");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_approvalRequestId_key" ON "journal_entries"("approvalRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_approvalRequestId_key" ON "transactions"("approvalRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_reversalEntryId_key" ON "transactions"("reversalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_reversalApprovalId_key" ON "transactions"("reversalApprovalId");

-- CreateIndex
CREATE INDEX "transactions_status_idx" ON "transactions"("status");

-- AddForeignKey
ALTER TABLE "voucher_lines" ADD CONSTRAINT "voucher_lines_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voucher_lines" ADD CONSTRAINT "voucher_lines_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voucher_lines" ADD CONSTRAINT "voucher_lines_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voucher_lines" ADD CONSTRAINT "voucher_lines_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================
-- Hand-written integrity rules
-- =============================================================================

ALTER TABLE "voucher_lines" ADD CONSTRAINT "vl_one_side"
  CHECK ("debit" >= 0 AND "credit" >= 0 AND (("debit" = 0) <> ("credit" = 0)));
ALTER TABLE "transactions" ADD CONSTRAINT "voucher_amount_nonneg" CHECK ("amount" >= 0);
-- Posted / reversed vouchers carry their number and journal entry; drafts and pending ones never do.
ALTER TABLE "transactions" ADD CONSTRAINT "voucher_posting_link" CHECK (
  ("status" IN ('POSTED', 'REVERSED')) = ("journalEntryId" IS NOT NULL)
  AND ("status" IN ('POSTED', 'REVERSED')) = ("voucherNo" IS NOT NULL)
  AND ("status" IN ('POSTED', 'REVERSED')) = ("amount" > 0));
ALTER TABLE "transactions" ADD CONSTRAINT "voucher_reversal_link" CHECK (
  ("status" = 'REVERSED') = ("reversalEntryId" IS NOT NULL));
ALTER TABLE "expenses" ADD CONSTRAINT "exp_reversal_link" CHECK (("status" = 'REVERSED') = ("reversalEntryId" IS NOT NULL));
ALTER TABLE "incomes" ADD CONSTRAINT "inc_reversal_link" CHECK (("status" = 'REVERSED') = ("reversalEntryId" IS NOT NULL));

-- ---------- Helpers ----------------------------------------------------------
-- Approval threshold (owner decisions D1 / D7, C2): the setting posting.journalApprovalThreshold,
-- 50000 when it was never saved. Values are strictly greater-than compared.
CREATE OR REPLACE FUNCTION dms_approval_threshold() RETURNS NUMERIC AS $$
DECLARE v TEXT;
BEGIN
  SELECT "value" #>> '{}' INTO v FROM "system_settings" WHERE "key" = 'posting.journalApprovalThreshold';
  IF v IS NULL OR v !~ '^\d+(\.\d{1,2})?$' THEN RETURN 50000; END IF;
  RETURN v::numeric;
END $$ LANGUAGE plpgsql STABLE;

-- A system Admin or Super Admin role (owner decision D13). A custom role can never qualify:
-- role codes are immutable and SUPER_ADMIN / ADMIN exist only as system roles (migration D).
CREATE OR REPLACE FUNCTION dms_is_admin_user(p_user TEXT) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM "users" u JOIN "roles" r ON r."id" = u."roleId"
    WHERE u."id" = p_user AND r."isSystem" AND r."code" IN ('SUPER_ADMIN', 'ADMIN'));
$$ LANGUAGE sql STABLE;

-- An approved request of the given type for one of the given entities, decided by a second person.
CREATE OR REPLACE FUNCTION dms_approval_ok(p_id TEXT, p_type TEXT, p_entities TEXT[], p_admins BOOLEAN) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM "approval_requests" a
    WHERE a."id" = p_id AND a."type"::text = p_type AND a."status" = 'APPROVED'
      AND a."entityId" = ANY(p_entities)
      AND a."decidedById" IS NOT NULL AND a."decidedById" <> a."requestedById"
      AND (NOT p_admins OR (dms_is_admin_user(a."requestedById") AND dms_is_admin_user(a."decidedById"))));
$$ LANGUAGE sql STABLE;

-- ---------- Which journal entries belong to a Phase 4 document ---------------
-- Rules below apply to the journal of an actual voucher, expense or income row. (Plain journals
-- written directly by tests with these sources and no document stay outside them; no application
-- code writes such journals.) The document row may be written after its journal in the same
-- transaction (expenses and income hold their journal id), so these checks run at COMMIT.
CREATE OR REPLACE FUNCTION dms_accounting_doc_of(p_entry TEXT) RETURNS TABLE (kind TEXT, voucher_type TEXT) AS $$
  SELECT 'VOUCHER', v."type"::text FROM "journal_entries" e JOIN "transactions" v ON v."id" = e."sourceId"
    WHERE e."id" = p_entry AND e."source" = 'VOUCHER'
  UNION ALL
  SELECT 'EXPENSE', NULL FROM "expenses" x WHERE x."journalEntryId" = p_entry
  UNION ALL
  SELECT 'INCOME', NULL FROM "incomes" i WHERE i."journalEntryId" = p_entry;
$$ LANGUAGE sql STABLE;

-- ---------- Journal entries that need an approval (checked at COMMIT) --------
--   * a JOURNAL voucher above the threshold, or touching Opening Balance Equity (D1, C1);
--   * the reversal, above the threshold, of a voucher / expense / income or of an opening-balance
--     entry (D7);
--   * the year-end closing entry: approved by two Admin / Super Admin users (D13).
CREATE OR REPLACE FUNCTION dms_check_entry_approval() RETURNS trigger AS $$
DECLARE v_type TEXT; v_orig_source TEXT; v_orig_sid TEXT; v_kind TEXT; v_ids TEXT[]; v_admins BOOLEAN := false;
BEGIN
  IF NEW."source" = 'VOUCHER' THEN
    SELECT d.voucher_type INTO v_type FROM dms_accounting_doc_of(NEW."id") d;
    IF v_type = 'JOURNAL' AND (NEW."totalDebit" > dms_approval_threshold() OR EXISTS (
        SELECT 1 FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
        WHERE l."journalEntryId" = NEW."id" AND c."systemKey" = 'OPENING_EQUITY')) THEN
      v_kind := 'JOURNAL_VOUCHER'; v_ids := ARRAY[NEW."sourceId"];
    END IF;
  ELSIF NEW."source" = 'REVERSAL' AND NEW."reversalOfId" IS NOT NULL THEN
    SELECT "source"::text, "sourceId" INTO v_orig_source, v_orig_sid FROM "journal_entries" WHERE "id" = NEW."reversalOfId";
    IF NEW."totalDebit" > dms_approval_threshold()
       AND (v_orig_source = 'OPENING_BALANCE' OR EXISTS (SELECT 1 FROM dms_accounting_doc_of(NEW."reversalOfId"))) THEN
      v_kind := 'REVERSAL'; v_ids := ARRAY[NEW."reversalOfId", COALESCE(v_orig_sid, NEW."reversalOfId")];
    END IF;
  ELSIF NEW."source"::text = 'YEAR_END_CLOSE' THEN
    v_kind := 'YEAR_END_CLOSE'; v_ids := ARRAY[NEW."financialYearId"]; v_admins := true;
  END IF;
  IF v_kind IS NOT NULL AND (NEW."approvalRequestId" IS NULL OR NOT dms_approval_ok(NEW."approvalRequestId", v_kind, v_ids, v_admins)) THEN
    RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: this entry needs an independent approval before it can be posted'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "je_approval_required"
  AFTER INSERT ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_entry_approval();

-- ---------- Accounts that Phase 4 documents may not use (checked at COMMIT) --
--   never: Inventory (control account), SR Receivable and Commission Payable (Phase 5, D10),
--          Retained Earnings (year-end close only), COGS and Rounding (C3);
--   journal vouchers only: AR / AP with the party (D9), Opening Balance Equity (D12), sales
--          revenue, sales returns and sales discount (C3).
CREATE OR REPLACE FUNCTION dms_check_accounting_doc_line() RETURNS trigger AS $$
DECLARE v_kind TEXT; v_vtype TEXT; v_key TEXT; v_name TEXT;
BEGIN
  SELECT d.kind, d.voucher_type INTO v_kind, v_vtype FROM dms_accounting_doc_of(NEW."journalEntryId") d;
  IF v_kind IS NULL THEN RETURN NULL; END IF;
  SELECT "systemKey", "name" INTO v_key, v_name FROM "chart_of_accounts" WHERE "id" = NEW."accountId";
  IF v_key IS NULL THEN RETURN NULL; END IF;
  IF v_key IN ('INVENTORY', 'SR_RECEIVABLE', 'COMMISSION_PAYABLE', 'RETAINED_EARNINGS', 'COGS', 'ROUNDING') THEN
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

CREATE CONSTRAINT TRIGGER "jel_accounting_doc_accounts"
  AFTER INSERT ON "journal_entry_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_accounting_doc_line();

-- ---------- Journal entries: also keep the approval link unchanged ----------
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
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'DMS_IMMUTABLE: posted journal entries cannot be modified';
END $$ LANGUAGE plpgsql;

-- ---------- Vouchers ---------------------------------------------------------
CREATE OR REPLACE FUNCTION dms_guard_voucher() RETURNS trigger AS $$
DECLARE e RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" = 'DRAFT' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'DMS_IMMUTABLE: only draft vouchers can be deleted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'DMS_VOUCHER_INVALID: a voucher starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- Posted and reversed vouchers: the only change is POSTED -> REVERSED, through a reversal entry.
  IF OLD."status" IN ('POSTED', 'REVERSED') THEN
    IF NOT (OLD."status" = 'POSTED' AND NEW."status" = 'REVERSED')
       OR (NEW."voucherNo", NEW."type", NEW."date", NEW."narration", NEW."reference", NEW."amount", NEW."journalEntryId",
           NEW."createdById", NEW."approvedById", NEW."createdAt", NEW."submittedById", NEW."submittedAt",
           NEW."postedById", NEW."postedAt", NEW."approvalRequestId")
          IS DISTINCT FROM
          (OLD."voucherNo", OLD."type", OLD."date", OLD."narration", OLD."reference", OLD."amount", OLD."journalEntryId",
           OLD."createdById", OLD."approvedById", OLD."createdAt", OLD."submittedById", OLD."submittedAt",
           OLD."postedById", OLD."postedAt", OLD."approvalRequestId") THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: posted vouchers cannot be changed; reverse them instead';
    END IF;
    SELECT * INTO e FROM "journal_entries" WHERE "id" = NEW."reversalEntryId";
    IF e."id" IS NULL OR e."reversalOfId" IS DISTINCT FROM NEW."journalEntryId"
       OR e."approvalRequestId" IS DISTINCT FROM NEW."reversalApprovalId"
       OR NEW."reversedAt" IS NULL OR NEW."reversedById" IS NULL OR btrim(COALESCE(NEW."reversalReason", '')) = '' THEN
      RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a voucher is reversed only by the reversal of its own entry, with a reason'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- Pending approval: the content is frozen while the approver looks at it.
  IF OLD."status" = 'PENDING_APPROVAL'
     AND (NEW."type", NEW."date", NEW."narration", NEW."reference", NEW."amount", NEW."createdById")
         IS DISTINCT FROM (OLD."type", OLD."date", OLD."narration", OLD."reference", OLD."amount", OLD."createdById") THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a voucher waiting for approval cannot be edited';
  END IF;

  IF NEW."status" = 'REVERSED' THEN
    RAISE EXCEPTION 'DMS_VOUCHER_INVALID: only a posted voucher can be reversed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" = 'POSTED' THEN
    SELECT * INTO e FROM "journal_entries" WHERE "id" = NEW."journalEntryId";
    IF e."id" IS NULL OR e."source" <> 'VOUCHER' OR e."sourceId" IS DISTINCT FROM NEW."id" OR e."status" <> 'POSTED'
       OR e."totalDebit" <> NEW."amount" OR e."date" <> NEW."date"
       OR e."approvalRequestId" IS DISTINCT FROM NEW."approvalRequestId"
       OR NEW."postedAt" IS NULL OR NEW."postedById" IS NULL THEN
      RAISE EXCEPTION 'DMS_VOUCHER_INVALID: a posted voucher must match its own journal entry' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "voucher_guard" BEFORE INSERT OR UPDATE OR DELETE ON "transactions"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_voucher();

-- Voucher lines change only while their voucher is a draft (a cascade from deleting the
-- draft finds no voucher any more and is allowed).
CREATE OR REPLACE FUNCTION dms_guard_voucher_line() RETURNS trigger AS $$
DECLARE v_status TEXT;
BEGIN
  SELECT "status"::text INTO v_status FROM "transactions"
    WHERE "id" = CASE WHEN TG_OP = 'DELETE' THEN OLD."voucherId" ELSE NEW."voucherId" END;
  IF v_status IS NOT NULL AND v_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: voucher lines can be changed only while the voucher is a draft';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."voucherId" <> OLD."voucherId" THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a line cannot move to another voucher';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "voucher_line_guard" BEFORE INSERT OR UPDATE OR DELETE ON "voucher_lines"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_voucher_line();

-- ---------- Expenses and other income ---------------------------------------
-- Posted when created (D5): the row must match its own EXPENSE / INCOME journal entry.
-- Afterwards only POSTED -> REVERSED is possible, through the reversal of that entry.
CREATE OR REPLACE FUNCTION dms_guard_expense_income() RETURNS trigger AS $$
DECLARE e RECORD; v_source TEXT;
BEGIN
  v_source := CASE WHEN TG_TABLE_NAME = 'expenses' THEN 'EXPENSE' ELSE 'INCOME' END;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: posted % cannot be deleted; reverse them instead', TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO e FROM "journal_entries" WHERE "id" = NEW."journalEntryId";
    IF NEW."status" <> 'POSTED' OR e."id" IS NULL OR e."source"::text <> v_source OR e."sourceId" IS DISTINCT FROM NEW."id"
       OR e."totalDebit" <> NEW."amount" OR e."date" <> NEW."date" OR e."status" <> 'POSTED' THEN
      RAISE EXCEPTION 'DMS_DOCUMENT_INVALID: % must match its own journal entry', TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT (OLD."status" = 'POSTED' AND NEW."status" = 'REVERSED')
     OR (to_jsonb(NEW) - ARRAY['status', 'reversalEntryId', 'reversedAt', 'reversedById', 'reversalReason', 'reversalApprovalId'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'reversalEntryId', 'reversedAt', 'reversedById', 'reversalReason', 'reversalApprovalId']) THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: posted % cannot be changed; reverse them instead', TG_TABLE_NAME;
  END IF;
  SELECT * INTO e FROM "journal_entries" WHERE "id" = NEW."reversalEntryId";
  IF e."id" IS NULL OR e."reversalOfId" IS DISTINCT FROM NEW."journalEntryId"
     OR e."approvalRequestId" IS DISTINCT FROM NEW."reversalApprovalId"
     OR NEW."reversedAt" IS NULL OR NEW."reversedById" IS NULL OR btrim(COALESCE(NEW."reversalReason", '')) = '' THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a document is reversed only by the reversal of its own entry, with a reason'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "expense_guard" BEFORE INSERT OR UPDATE OR DELETE ON "expenses"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_expense_income();
CREATE TRIGGER "income_guard" BEFORE INSERT OR UPDATE OR DELETE ON "incomes"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_expense_income();

-- A category points at an active, postable account of the right type that documents may use.
CREATE OR REPLACE FUNCTION dms_check_category_account() RETURNS trigger AS $$
DECLARE c RECORD; v_type TEXT;
BEGIN
  v_type := CASE WHEN TG_TABLE_NAME = 'expense_categories' THEN 'EXPENSE' ELSE 'INCOME' END;
  SELECT * INTO c FROM "chart_of_accounts" WHERE "id" = NEW."coaId";
  IF c."type"::text <> v_type OR c."isGroup" OR NOT c."isActive"
     OR c."systemKey" IN ('COGS', 'ROUNDING', 'SALES_WHOLESALE', 'SALES_RETAIL', 'SALES_RETURNS', 'SALES_DISCOUNT') THEN
    RAISE EXCEPTION 'DMS_CATEGORY_INVALID: the category must use an active % account that expenses / income may post to', lower(v_type)
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "expense_category_account" BEFORE INSERT OR UPDATE OF "coaId" ON "expense_categories"
  FOR EACH ROW EXECUTE FUNCTION dms_check_category_account();
CREATE TRIGGER "income_category_account" BEFORE INSERT OR UPDATE OF "coaId" ON "income_categories"
  FOR EACH ROW EXECUTE FUNCTION dms_check_category_account();
