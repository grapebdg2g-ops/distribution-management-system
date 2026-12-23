-- =============================================================================
-- Phase 5 Step 4 (M3, docs/PHASE5_PLAN.md §4 M3, §19 G1–G9): commission rules, monthly commission statements and
-- commission payments, plus the allocation date of G8. Forward-only; no existing row is changed.
--
--   * Rules (commission_rules, unused since Phase 1): one rate per SR/DSR or one default per rep type, effective
--     dates, no overlap, a rule used by a statement is never changed (only ended), never deleted (G6).
--   * Statements: one per rep and month, in month order, after the month has ended; DRAFT → SUBMITTED (sr:POST) →
--     POSTED only through an approved COMMISSION_STATEMENT request decided by another user holding sr:APPROVE and
--     accounting:APPROVE (P5-Q8, B3; dms_may_decide already covers the type). A rejected statement goes back to
--     DRAFT. Posted statements never change and are never deleted.
--   * Each statement keeps the allocation / reversal / return events it counted (each event counted by one
--     statement only) and its lines (one per invoice and date): base, rule, rate, amount (G1–G3, G9).
--   * Journal on posting, dated the month's last day: Dr 6800 Commission Expense / Cr 2300 Commission Payable (rep);
--     a negative statement (clawbacks larger than new commission) posts the mirror; a zero statement has none.
--   * Payments: Dr 2300 (rep) / Cr money account, sr:POST, never above the rep's Commission Payable, never changed.
-- =============================================================================

-- ---------- G8: the date an allocation was made -------------------------------------------------------------
-- Nullable: every existing row stays as it is (allocations are immutable); an empty date means the collection's
-- date. New rows: the collection's date when allocated with it, the day of applying for later credit allocations.
ALTER TABLE "sales_payment_allocations" ADD COLUMN "allocatedOn" DATE;

CREATE OR REPLACE FUNCTION dms_stamp_allocation_date() RETURNS trigger AS $$
DECLARE v_paid DATE;
BEGIN
  SELECT "date" INTO v_paid FROM "sales_payments" WHERE "id" = NEW."paymentId";
  IF NEW."allocatedOn" IS NULL THEN NEW."allocatedOn" := v_paid; END IF;
  IF NEW."allocatedOn" < v_paid OR NEW."allocatedOn" > (now() AT TIME ZONE 'Asia/Dhaka')::date THEN
    RAISE EXCEPTION 'DMS_SALES_INVALID: an allocation is dated between its collection''s date and today' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sales_payment_allocations_date" BEFORE INSERT ON "sales_payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION dms_stamp_allocation_date();

-- ---------- Rules -------------------------------------------------------------------------------------------
ALTER TABLE "commission_rules"
  ADD COLUMN "note" TEXT,
  ADD COLUMN "createdById" TEXT,
  ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "updatedAt" TIMESTAMP(3);
CREATE INDEX "commission_rules_repId_idx" ON "commission_rules"("repId");
CREATE INDEX "commission_rules_repType_idx" ON "commission_rules"("repType");

-- ---------- Statements --------------------------------------------------------------------------------------
CREATE TYPE "CommissionStatementStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'POSTED');

CREATE TABLE "commission_statements" (
    "id" TEXT NOT NULL,
    "statementNo" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "status" "CommissionStatementStatus" NOT NULL DEFAULT 'DRAFT',
    "base" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "calculatedById" TEXT NOT NULL,
    "calculatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedById" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvalId" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "journalEntryId" TEXT,
    CONSTRAINT "commission_statements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cs_month_start" CHECK ("month" = date_trunc('month', "month")::date),
    CONSTRAINT "cs_period_end" CHECK ("periodEnd" = ("month" + INTERVAL '1 month' - INTERVAL '1 day')::date)
);
CREATE UNIQUE INDEX "commission_statements_statementNo_key" ON "commission_statements"("statementNo");
CREATE UNIQUE INDEX "commission_statements_repId_month_key" ON "commission_statements"("repId", "month");
CREATE UNIQUE INDEX "commission_statements_approvalId_key" ON "commission_statements"("approvalId");
CREATE UNIQUE INDEX "commission_statements_journalEntryId_key" ON "commission_statements"("journalEntryId");
-- One open (not yet posted) statement per rep at a time, so statements are calculated and posted in month order.
CREATE UNIQUE INDEX "commission_statements_one_open" ON "commission_statements"("repId") WHERE "status" <> 'POSTED';
ALTER TABLE "commission_statements" ADD CONSTRAINT "commission_statements_repId_fkey" FOREIGN KEY ("repId") REFERENCES "sales_representatives"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "commission_statements" ADD CONSTRAINT "commission_statements_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "commission_statement_events" (
    "id" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "paymentId" TEXT,
    "returnId" TEXT,
    "amount" DECIMAL(18,2) NOT NULL,
    CONSTRAINT "commission_statement_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cse_kind" CHECK (
      ("kind" IN ('ALLOCATION', 'ALLOCATION_REVERSAL') AND "paymentId" IS NOT NULL AND "returnId" IS NULL)
      OR ("kind" = 'RETURN' AND "returnId" IS NOT NULL AND "paymentId" IS NULL))
);
CREATE UNIQUE INDEX "commission_statement_events_eventKey_key" ON "commission_statement_events"("eventKey");
CREATE INDEX "commission_statement_events_statementId_idx" ON "commission_statement_events"("statementId");
CREATE INDEX "commission_statement_events_saleId_idx" ON "commission_statement_events"("saleId");
ALTER TABLE "commission_statement_events" ADD CONSTRAINT "commission_statement_events_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "commission_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "commission_statement_events" ADD CONSTRAINT "commission_statement_events_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "commission_statement_events" ADD CONSTRAINT "commission_statement_events_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "sales_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "commission_statement_events" ADD CONSTRAINT "commission_statement_events_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "sales_returns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "commission_statement_lines" (
    "id" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "priorPeriod" BOOLEAN NOT NULL,
    "base" DECIMAL(18,2) NOT NULL,
    "ruleId" TEXT NOT NULL,
    "rate" DECIMAL(18,4) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    CONSTRAINT "commission_statement_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "csl_base_nonzero" CHECK ("base" <> 0),
    CONSTRAINT "csl_amount" CHECK ("amount" = round("base" * "rate" / 100, 2))
);
CREATE UNIQUE INDEX "commission_statement_lines_statementId_saleId_date_key" ON "commission_statement_lines"("statementId", "saleId", "date");
CREATE INDEX "commission_statement_lines_saleId_idx" ON "commission_statement_lines"("saleId");
CREATE INDEX "commission_statement_lines_ruleId_idx" ON "commission_statement_lines"("ruleId");
ALTER TABLE "commission_statement_lines" ADD CONSTRAINT "commission_statement_lines_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "commission_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "commission_statement_lines" ADD CONSTRAINT "commission_statement_lines_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "commission_statement_lines" ADD CONSTRAINT "commission_statement_lines_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "commission_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- Payments ----------------------------------------------------------------------------------------
CREATE TABLE "commission_payments" (
    "id" TEXT NOT NULL,
    "paymentNo" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "repId" TEXT NOT NULL,
    "moneyAccountId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "journalEntryId" TEXT NOT NULL,
    CONSTRAINT "commission_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cp_amount_positive" CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX "commission_payments_paymentNo_key" ON "commission_payments"("paymentNo");
CREATE UNIQUE INDEX "commission_payments_journalEntryId_key" ON "commission_payments"("journalEntryId");
CREATE INDEX "commission_payments_repId_date_idx" ON "commission_payments"("repId", "date");
ALTER TABLE "commission_payments" ADD CONSTRAINT "commission_payments_repId_fkey" FOREIGN KEY ("repId") REFERENCES "sales_representatives"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "commission_payments" ADD CONSTRAINT "commission_payments_moneyAccountId_fkey" FOREIGN KEY ("moneyAccountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "commission_payments" ADD CONSTRAINT "commission_payments_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- Which rule applies to a rep on a date (G3): the rep's own rule wins over its type's default -------
CREATE OR REPLACE FUNCTION dms_commission_rule(p_rep TEXT, p_date DATE) RETURNS TEXT AS $$
  SELECT r."id" FROM "commission_rules" r
   WHERE r."basis" = 'NET_COLLECTED_SALES' AND r."effectiveFrom" <= p_date AND (r."effectiveTo" IS NULL OR r."effectiveTo" >= p_date)
     AND (r."repId" = p_rep OR (r."repId" IS NULL AND r."repType" = (SELECT "type" FROM "sales_representatives" WHERE "id" = p_rep)))
   ORDER BY (r."repId" IS NULL), r."effectiveFrom" DESC
   LIMIT 1
$$ LANGUAGE sql STABLE;

-- ---------- Rule guard (G6) ---------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION dms_guard_commission_rule() RETURNS trigger AS $$
DECLARE v_last DATE; v_used BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: commission rules are never deleted; end them instead' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."basis" <> 'NET_COLLECTED_SALES' THEN
    RAISE EXCEPTION 'DMS_COMMISSION_INVALID: commission is calculated on net collected sales only (decision 10, P5-Q6)' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."repId" IS NULL) = (NEW."repType" IS NULL) THEN
    RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a rule is for one SR/DSR or the default of one rep type' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."rate" < 0 OR NEW."rate" > 100 THEN
    RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a commission rate is between 0 and 100 percent' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."effectiveTo" IS NOT NULL AND NEW."effectiveTo" < NEW."effectiveFrom" THEN
    RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a rule ends on or after the day it starts' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."createdById" IS NULL OR NOT dms_approver_can(NEW."createdById", 'sr', 'EDIT') THEN
      RAISE EXCEPTION 'DMS_COMMISSION_INVALID: commission rules are managed with sr:EDIT' USING ERRCODE = 'check_violation';
    END IF;
    NEW."createdAt" := clock_timestamp();
    NEW."updatedAt" := NULL;
  ELSE
    IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
    IF NEW."id" <> OLD."id" OR NEW."createdById" IS DISTINCT FROM OLD."createdById" OR NEW."createdAt" <> OLD."createdAt" THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: a commission rule keeps its identity' USING ERRCODE = 'check_violation';
    END IF;
    SELECT MAX(l."date"), COUNT(*) > 0 INTO v_last, v_used FROM "commission_statement_lines" l WHERE l."ruleId" = OLD."id";
    IF v_used THEN
      -- Used by a statement: only ended (effectiveTo set once), never before the last date it was used for.
      IF (to_jsonb(NEW) - ARRAY['effectiveTo', 'updatedAt', 'note']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['effectiveTo', 'updatedAt', 'note'])
         OR OLD."effectiveTo" IS NOT NULL OR NEW."effectiveTo" IS NULL OR NEW."effectiveTo" < v_last THEN
        RAISE EXCEPTION 'DMS_IMMUTABLE: a commission rule used by a statement is never changed; end it (not before %) and add a new one', v_last
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    NEW."updatedAt" := clock_timestamp();
  END IF;
  -- No overlapping rules for the same rep, or for the same rep type's default.
  PERFORM pg_advisory_xact_lock(hashtext('commission_rule:' || COALESCE(NEW."repId", 'type:' || NEW."repType"::text)));
  IF EXISTS (
    SELECT 1 FROM "commission_rules" r
     WHERE r."id" <> NEW."id"
       AND ((NEW."repId" IS NOT NULL AND r."repId" = NEW."repId") OR (NEW."repId" IS NULL AND r."repId" IS NULL AND r."repType" = NEW."repType"))
       AND daterange(r."effectiveFrom", r."effectiveTo", '[]') && daterange(NEW."effectiveFrom", NEW."effectiveTo", '[]')) THEN
    RAISE EXCEPTION 'DMS_COMMISSION_OVERLAP: another commission rule already covers part of this period' USING ERRCODE = 'check_violation';
  END IF;
  -- A rep's own rule wins over the default: it may not cover a date that a submitted or posted statement of that rep
  -- already calculated with another rule, so "the rule in force on each date" (G3) never changes after the fact.
  IF NEW."repId" IS NOT NULL AND EXISTS (
    SELECT 1 FROM "commission_statement_lines" l JOIN "commission_statements" s ON s."id" = l."statementId"
     WHERE s."repId" = NEW."repId" AND s."status" <> 'DRAFT' AND l."ruleId" <> NEW."id"
       AND l."date" >= NEW."effectiveFrom" AND (NEW."effectiveTo" IS NULL OR l."date" <= NEW."effectiveTo")) THEN
    RAISE EXCEPTION 'DMS_COMMISSION_USED_PERIOD: a submitted or posted commission statement already used another rule for part of this period'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "commission_rules_guard" BEFORE INSERT OR UPDATE OR DELETE ON "commission_rules"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_commission_rule();

-- ---------- Statement guard ---------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION dms_guard_commission_statement() RETURNS trigger AS $$
DECLARE a RECORD; v_today DATE := (now() AT TIME ZONE 'Asia/Dhaka')::date;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: commission statements are never deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' OR NEW."submittedById" IS NOT NULL OR NEW."approvalId" IS NOT NULL OR NEW."decidedById" IS NOT NULL
       OR NEW."journalEntryId" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a commission statement starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT dms_approver_can(NEW."createdById", 'sr', 'POST') OR NEW."calculatedById" <> NEW."createdById" THEN
      RAISE EXCEPTION 'DMS_COMMISSION_INVALID: calculating a commission statement needs sr:POST' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."periodEnd" >= v_today THEN
      RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a month''s commission statement is made only after the month has ended (G4)' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "commission_statements" s WHERE s."repId" = NEW."repId" AND s."month" >= NEW."month") THEN
      RAISE EXCEPTION 'DMS_COMMISSION_ORDER: this SR/DSR already has a statement for this or a later month (G4)' USING ERRCODE = 'check_violation';
    END IF;
    NEW."createdAt" := clock_timestamp();
    NEW."calculatedAt" := NEW."createdAt";
    RETURN NEW;
  END IF;
  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF NEW."id" <> OLD."id" OR NEW."statementNo" <> OLD."statementNo" OR NEW."repId" <> OLD."repId" OR NEW."month" <> OLD."month"
     OR NEW."periodEnd" <> OLD."periodEnd" OR NEW."createdById" <> OLD."createdById" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a commission statement keeps its number, rep and month' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" = 'POSTED' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a posted commission statement never changes; later changes appear in the next statement' USING ERRCODE = 'check_violation';
  END IF;

  IF OLD."status" = 'DRAFT' AND NEW."status" = 'DRAFT' THEN
    -- Recalculation by an sr:POST user.
    IF NEW."submittedById" IS NOT NULL OR NEW."approvalId" IS NOT NULL OR NEW."decidedById" IS NOT NULL OR NEW."journalEntryId" IS NOT NULL
       OR NOT dms_approver_can(NEW."calculatedById", 'sr', 'POST') THEN
      RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a draft is recalculated by an sr:POST user' USING ERRCODE = 'check_violation';
    END IF;
    NEW."calculatedAt" := clock_timestamp();
    RETURN NEW;
  END IF;

  IF OLD."status" = 'DRAFT' AND NEW."status" = 'SUBMITTED' THEN
    SELECT * INTO a FROM "approval_requests" WHERE "id" = NEW."approvalId";
    IF NEW."base" <> OLD."base" OR NEW."amount" <> OLD."amount" OR NEW."calculatedById" <> OLD."calculatedById"
       OR NEW."decidedById" IS NOT NULL OR NEW."journalEntryId" IS NOT NULL
       OR NOT dms_approver_can(NEW."submittedById", 'sr', 'POST')
       OR NOT FOUND OR a."type" <> 'COMMISSION_STATEMENT' OR a."entityId" <> NEW."id" OR a."status" <> 'PENDING'
       OR a."requestedById" <> NEW."submittedById" THEN
      RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a statement is submitted by an sr:POST user with its own approval request' USING ERRCODE = 'check_violation';
    END IF;
    NEW."submittedAt" := clock_timestamp();
    RETURN NEW;
  END IF;

  IF OLD."status" = 'SUBMITTED' AND NEW."status" = 'DRAFT' THEN
    -- Rejected: back to draft for recalculation (the decided request stays in approval_requests).
    SELECT * INTO a FROM "approval_requests" WHERE "id" = OLD."approvalId";
    IF NOT FOUND OR a."status" <> 'REJECTED' OR NEW."approvalId" IS NOT NULL OR NEW."submittedById" IS NOT NULL
       OR NEW."decidedById" IS NOT NULL OR NEW."journalEntryId" IS NOT NULL OR NEW."base" <> OLD."base" OR NEW."amount" <> OLD."amount" THEN
      RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: a submitted statement returns to draft only when its request is rejected' USING ERRCODE = 'check_violation';
    END IF;
    NEW."submittedAt" := NULL;
    RETURN NEW;
  END IF;

  IF OLD."status" = 'SUBMITTED' AND NEW."status" = 'POSTED' THEN
    SELECT * INTO a FROM "approval_requests" WHERE "id" = NEW."approvalId";
    IF NEW."approvalId" IS DISTINCT FROM OLD."approvalId" OR NEW."base" <> OLD."base" OR NEW."amount" <> OLD."amount"
       OR NEW."submittedById" IS DISTINCT FROM OLD."submittedById" OR NEW."calculatedById" <> OLD."calculatedById"
       OR NOT dms_approval_ok(NEW."approvalId", 'COMMISSION_STATEMENT', ARRAY[NEW."id"], false)
       OR a."decidedById" IS DISTINCT FROM NEW."decidedById" OR a."requestedById" <> NEW."submittedById"
       OR NOT dms_sr_accounting_approver(NEW."decidedById") THEN
      RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: a commission statement posts only through its own approval by another user holding sr:APPROVE and accounting:APPROVE'
        USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW."amount" = 0) <> (NEW."journalEntryId" IS NULL) THEN
      RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a posted statement has a journal exactly when its amount is not zero' USING ERRCODE = 'check_violation';
    END IF;
    NEW."decidedAt" := clock_timestamp();
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a commission statement moves draft → submitted → posted (or back to draft when rejected)'
    USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "commission_statements_guard" BEFORE INSERT OR UPDATE OR DELETE ON "commission_statements"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_commission_statement();

-- At COMMIT, a submitted or posted statement's figures are the sums of its lines, and a posted one's journal is
-- Dr 6800 / Cr 2300 (rep) for its amount (the mirror for a negative amount), source COMMISSION, dated the month's end.
CREATE OR REPLACE FUNCTION dms_check_commission_statement() RETURNS trigger AS $$
DECLARE v_base NUMERIC; v_amount NUMERIC; v_ok BOOLEAN; e RECORD; v_abs NUMERIC; s RECORD;
BEGIN
  SELECT * INTO s FROM "commission_statements" WHERE "id" = NEW."id";
  IF s."status" = 'DRAFT' THEN RETURN NULL; END IF;
  SELECT COALESCE(SUM("base"), 0), COALESCE(SUM("amount"), 0) INTO v_base, v_amount FROM "commission_statement_lines" WHERE "statementId" = s."id";
  IF v_base <> s."base" OR v_amount <> s."amount" THEN
    RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a statement''s base and amount are the sums of its lines' USING ERRCODE = 'check_violation';
  END IF;
  -- Each line still uses the rule in force on its date when the statement is submitted and when it posts (G3).
  IF EXISTS (SELECT 1 FROM "commission_statement_lines" l
              WHERE l."statementId" = s."id" AND l."ruleId" IS DISTINCT FROM dms_commission_rule(s."repId", l."date")) THEN
    RAISE EXCEPTION 'DMS_COMMISSION_STALE: the commission rules changed since this statement was calculated; recalculate it' USING ERRCODE = 'check_violation';
  END IF;
  IF s."status" = 'POSTED' AND s."journalEntryId" IS NOT NULL THEN
    SELECT * INTO e FROM "journal_entries" WHERE "id" = s."journalEntryId";
    v_abs := abs(s."amount");
    SELECT COUNT(*) = 2
       AND bool_or(c."systemKey" = 'COMMISSION_EXPENSE' AND l."salesRepId" IS NULL
                   AND l."debit" = GREATEST(s."amount", 0) AND l."credit" = GREATEST(-s."amount", 0))
       AND bool_or(c."systemKey" = 'COMMISSION_PAYABLE' AND l."salesRepId" = s."repId"
                   AND l."credit" = GREATEST(s."amount", 0) AND l."debit" = GREATEST(-s."amount", 0))
      INTO v_ok
      FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE l."journalEntryId" = s."journalEntryId";
    IF e."source" <> 'COMMISSION' OR e."sourceId" IS DISTINCT FROM s."id" OR e."date" <> s."periodEnd"
       OR e."totalDebit" <> v_abs OR NOT COALESCE(v_ok, false) THEN
      RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a statement''s journal is Dr Commission Expense / Cr Commission Payable (rep) for its amount, dated the month''s last day'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "commission_statements_check"
  AFTER INSERT OR UPDATE ON "commission_statements"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_commission_statement();

-- ---------- Lines and events: written and removed only while their statement is a draft --------------------
CREATE OR REPLACE FUNCTION dms_guard_commission_statement_child() RETURNS trigger AS $$
DECLARE s RECORD; v_sid TEXT; v_rep TEXT; v_sale_date DATE; v_rule RECORD;
        v_alloc NUMERIC; v_date DATE; v_status TEXT; v_je TEXT; v_ret RECORD;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: commission statement lines and events are never changed' USING ERRCODE = 'check_violation';
  END IF;
  v_sid := CASE WHEN TG_OP = 'DELETE' THEN OLD."statementId" ELSE NEW."statementId" END;
  SELECT * INTO s FROM "commission_statements" WHERE "id" = v_sid FOR UPDATE;
  IF NOT FOUND OR s."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: only a draft commission statement''s lines and events change' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;

  -- Commission goes to the rep stamped on the invoice at its posting (B5, B6, C1), for dates up to the month's end.
  SELECT "salesRepId", "date" INTO v_rep, v_sale_date FROM "sales" WHERE "id" = NEW."saleId" AND "journalEntryId" IS NOT NULL;
  IF v_rep IS DISTINCT FROM s."repId" OR NEW."date" > s."periodEnd" THEN
    RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a statement covers posted invoices of its own SR/DSR up to the month''s end' USING ERRCODE = 'check_violation';
  END IF;

  IF TG_TABLE_NAME = 'commission_statement_lines' THEN
    IF NEW."priorPeriod" <> (NEW."date" < s."month") THEN
      RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a line is a prior-period line exactly when it is dated before the month' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO v_rule FROM "commission_rules" WHERE "id" = dms_commission_rule(s."repId", NEW."date");
    IF NOT FOUND OR v_rule."id" <> NEW."ruleId" OR v_rule."rate" <> NEW."rate" THEN
      RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a line uses the commission rule in force for its SR/DSR on its date (G3)' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- Events: each one is a fact of the posted records (G1–G3, G8).
  IF NEW."kind" = 'ALLOCATION' OR NEW."kind" = 'ALLOCATION_REVERSAL' THEN
    SELECT a."amount", COALESCE(a."allocatedOn", p."date"), p."status"::text, p."journalEntryId"
      INTO v_alloc, v_date, v_status, v_je
      FROM "sales_payment_allocations" a JOIN "sales_payments" p ON p."id" = a."paymentId"
     WHERE a."paymentId" = NEW."paymentId" AND a."saleId" = NEW."saleId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'DMS_COMMISSION_INVALID: an allocation event names an allocation that does not exist' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."kind" = 'ALLOCATION' THEN
      IF NEW."amount" <> v_alloc OR NEW."date" <> v_date OR NEW."eventKey" <> 'A:' || NEW."paymentId" || ':' || NEW."saleId" THEN
        RAISE EXCEPTION 'DMS_COMMISSION_INVALID: an allocation event carries the allocation''s amount and date' USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      SELECT r."date" INTO v_date FROM "journal_entries" r WHERE r."reversalOfId" = v_je;
      IF v_status <> 'REVERSED' OR v_date IS NULL OR NEW."amount" <> -v_alloc OR NEW."date" <> v_date
         OR NEW."eventKey" <> 'X:' || NEW."paymentId" || ':' || NEW."saleId" THEN
        RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a reversal event carries the reversed allocation (negative) and the reversal''s date' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  ELSE
    SELECT * INTO v_ret FROM "sales_returns" WHERE "id" = NEW."returnId";
    IF NOT FOUND OR v_ret."status" <> 'POSTED' OR v_ret."saleId" IS DISTINCT FROM NEW."saleId" OR NEW."amount" <> v_ret."total"
       OR NEW."date" <> v_ret."date" OR NEW."eventKey" <> 'R:' || NEW."returnId" THEN
      RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a return event carries a posted return''s goods credit and date' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "commission_statement_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "commission_statement_lines"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_commission_statement_child();
CREATE TRIGGER "commission_statement_events_guard" BEFORE INSERT OR UPDATE OR DELETE ON "commission_statement_events"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_commission_statement_child();

-- ---------- Payment guard and journal (G7) ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION dms_guard_commission_payment() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: commission payments are never changed or deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT dms_approver_can(NEW."createdById", 'sr', 'POST') THEN
    RAISE EXCEPTION 'DMS_COMMISSION_INVALID: paying commission needs sr:POST' USING ERRCODE = 'check_violation';
  END IF;
  NEW."createdAt" := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "commission_payments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "commission_payments"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_commission_payment();

CREATE OR REPLACE FUNCTION dms_check_commission_payment() RETURNS trigger AS $$
DECLARE v_coa TEXT; e RECORD; v_ok BOOLEAN;
BEGIN
  SELECT "coaId" INTO v_coa FROM "accounts" WHERE "id" = NEW."moneyAccountId";
  SELECT * INTO e FROM "journal_entries" WHERE "id" = NEW."journalEntryId";
  SELECT COUNT(*) = 2
     AND bool_or(c."systemKey" = 'COMMISSION_PAYABLE' AND l."debit" = NEW."amount" AND l."credit" = 0 AND l."salesRepId" = NEW."repId")
     AND bool_or(l."accountId" = v_coa AND l."credit" = NEW."amount" AND l."debit" = 0)
    INTO v_ok
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE l."journalEntryId" = NEW."journalEntryId";
  IF e."source" <> 'COMMISSION_PAYMENT' OR e."sourceId" IS DISTINCT FROM NEW."id" OR e."date" <> NEW."date" OR NOT COALESCE(v_ok, false) THEN
    RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a commission payment''s journal is Dr Commission Payable (rep) / Cr its money account for its amount'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM "sales_representatives" WHERE "id" = NEW."repId" FOR UPDATE;
  IF dms_rep_balance(NEW."repId", 'COMMISSION_PAYABLE') < 0 THEN
    RAISE EXCEPTION 'DMS_COMMISSION_INVALID: a commission payment cannot exceed the SR/DSR''s commission payable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "commission_payments_journal"
  AFTER INSERT ON "commission_payments"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_commission_payment();

-- ---------- Statement and payment journals are never reversed -----------------------------------------------
-- A posted statement never changes (later changes appear in the next statement) and a commission payment reversal
-- is not part of Phase 5 (G7), so a REVERSAL of either journal is refused at COMMIT.
CREATE OR REPLACE FUNCTION dms_check_commission_not_reversed() RETURNS trigger AS $$
BEGIN
  IF NEW."source" <> 'REVERSAL' OR NEW."reversalOfId" IS NULL THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM "commission_statements" WHERE "journalEntryId" = NEW."reversalOfId")
     OR EXISTS (SELECT 1 FROM "commission_payments" WHERE "journalEntryId" = NEW."reversalOfId") THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a commission statement or commission payment journal is never reversed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "jes_commission_not_reversed"
  AFTER INSERT ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_commission_not_reversed();

-- ---------- No TRUNCATE on the new tables (as migration 20261219000900) --------------------------------------
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "commission_rules" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "commission_statements" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "commission_statement_lines" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "commission_statement_events" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "commission_payments" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
