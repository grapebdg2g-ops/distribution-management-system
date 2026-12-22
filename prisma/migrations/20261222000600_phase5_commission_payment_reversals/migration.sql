-- =============================================================================
-- Phase 5 Step 10a — reversal of a commission payment (OD-36, OD-38, OD-39; docs/PHASE5_STEP10A_PLAN.md).
--
-- A commission payment and its journal lines never change. It is corrected by one separate reversal document with
-- the mirror of its journal (Dr money account / Cr 2300 Commission Payable of the rep). Forward-only and additive:
-- no existing row changes. Two functions are replaced: dms_may_decide (one type added, all others unchanged) and
-- dms_check_commission_not_reversed (a payment's journal may now be reversed, only by its reversal document).
-- =============================================================================

-- ---------- 1. The reversal document -----------------------------------------------------------------------------
-- Rep, amount and money account are those of the payment and are not stored a second time.
CREATE TABLE "commission_payment_reversals" (
    "id" TEXT NOT NULL,
    "reversalNo" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "paymentId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "approvalId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "journalEntryId" TEXT NOT NULL,
    CONSTRAINT "commission_payment_reversals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cpr_reason" CHECK (length(btrim("reason")) >= 5)
);
CREATE UNIQUE INDEX "commission_payment_reversals_reversalNo_key" ON "commission_payment_reversals"("reversalNo");
CREATE UNIQUE INDEX "commission_payment_reversals_paymentId_key" ON "commission_payment_reversals"("paymentId");
CREATE UNIQUE INDEX "commission_payment_reversals_approvalId_key" ON "commission_payment_reversals"("approvalId");
CREATE UNIQUE INDEX "commission_payment_reversals_journalEntryId_key" ON "commission_payment_reversals"("journalEntryId");
ALTER TABLE "commission_payment_reversals" ADD CONSTRAINT "commission_payment_reversals_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "commission_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "commission_payment_reversals" ADD CONSTRAINT "commission_payment_reversals_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- 2. Who may reverse, and when ---------------------------------------------------------------------------
-- sr:APPROVE and accounting:APPROVE; never the user who recorded the payment, directly or with an approved request;
-- the rep is active (OD-39). At or below the threshold directly; above it an approved COMMISSION_PAYMENT_REVERSAL
-- request for this payment, used once, requester ≠ approver, not decided by the recorder (OD-38; the recorder may ask).
CREATE OR REPLACE FUNCTION dms_guard_commission_payment_reversal() RETURNS trigger AS $$
DECLARE p RECORD; v_status TEXT;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: commission payment reversals are never changed or deleted' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO p FROM "commission_payments" WHERE "id" = NEW."paymentId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: commission payment not found' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "status"::text INTO v_status FROM "sales_representatives" WHERE "id" = p."repId" FOR UPDATE;
  IF v_status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: the SR/DSR is inactive; reactivate it before reversing' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT dms_sr_accounting_approver(NEW."createdById") THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: reversing a commission payment needs sr:APPROVE and accounting:APPROVE' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."createdById" = p."createdById" THEN
    RAISE EXCEPTION 'DMS_COMMISSION_RECORDER: the user who recorded this commission payment cannot reverse it; another user must' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "journal_entries" e WHERE e."id" = NEW."journalEntryId" AND e."reversalOfId" = p."journalEntryId"
                    AND e."source" = 'REVERSAL' AND e."date" = NEW."date" AND e."approvalRequestId" IS NOT DISTINCT FROM NEW."approvalId") THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a commission payment is reversed by the reversal of its own journal' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."approvalId" IS NULL THEN
    IF p."amount" > dms_approval_threshold() THEN
      RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: reversing this commission payment needs an independent approval' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NOT dms_approval_ok(NEW."approvalId", 'COMMISSION_PAYMENT_REVERSAL', ARRAY[p."id"], false)
     OR EXISTS (SELECT 1 FROM "approval_requests" a WHERE a."id" = NEW."approvalId" AND a."decidedById" = p."createdById") THEN
    RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: the commission payment reversal has no approved request from an independent approver' USING ERRCODE = 'check_violation';
  END IF;
  NEW."createdAt" := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "commission_payment_reversals_guard" BEFORE INSERT OR UPDATE OR DELETE ON "commission_payment_reversals"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_commission_payment_reversal();

-- ---------- 3. The mirror journal, checked at COMMIT ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION dms_check_commission_payment_reversal() RETURNS trigger AS $$
DECLARE p RECORD; v_coa TEXT; v_ok BOOLEAN;
BEGIN
  SELECT * INTO p FROM "commission_payments" WHERE "id" = NEW."paymentId";
  SELECT "coaId" INTO v_coa FROM "accounts" WHERE "id" = p."moneyAccountId";
  SELECT COUNT(*) = 2
     AND bool_or(c."systemKey" = 'COMMISSION_PAYABLE' AND l."credit" = p."amount" AND l."debit" = 0 AND l."salesRepId" = p."repId")
     AND bool_or(l."accountId" = v_coa AND l."debit" = p."amount" AND l."credit" = 0)
    INTO v_ok
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE l."journalEntryId" = NEW."journalEntryId";
  IF NOT COALESCE(v_ok, false) OR NOT EXISTS (SELECT 1 FROM "journal_entries" WHERE "id" = p."journalEntryId" AND "status" = 'REVERSED') THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a commission payment reversal is Dr the payment''s money account / Cr Commission Payable (rep) for its amount, and its entry becomes reversed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "commission_payment_reversals_journal"
  AFTER INSERT ON "commission_payment_reversals"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_commission_payment_reversal();

-- ---------- 4. A reversal of a payment's journal only through its document; a statement's never -----------------------
-- Replaces the function of migration 20261220000600 (trigger jes_commission_not_reversed is unchanged).
CREATE OR REPLACE FUNCTION dms_check_commission_not_reversed() RETURNS trigger AS $$
BEGIN
  IF NEW."source" <> 'REVERSAL' OR NEW."reversalOfId" IS NULL THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM "commission_statements" WHERE "journalEntryId" = NEW."reversalOfId") THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a commission statement journal is never reversed' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "commission_payments" WHERE "journalEntryId" = NEW."reversalOfId")
     AND NOT EXISTS (SELECT 1 FROM "commission_payment_reversals" WHERE "journalEntryId" = NEW."id") THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a commission payment journal is reversed only through its own reversal document' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

-- ---------- 5. Who may decide (mirror of canDecide and commissionPaymentReversalBlockers in approvals/service.ts) ----
-- Identical to migration 20261220000900 except COMMISSION_PAYMENT_REVERSAL: sr:APPROVE and accounting:APPROVE and, for a
-- real request (an entity id), a commission payment that the decider did not record (OD-38). Called without an entity
-- id (the type-level comparison with canDecide) only the permissions apply.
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
    WHEN p_type = 'COMMISSION_PAYMENT_REVERSAL' THEN dms_approver_can(p_user, 'sr', 'APPROVE') AND dms_approver_can(p_user, 'accounting', 'APPROVE') AND (
      p_entity_id IS NULL OR (p_entity = 'CommissionPayment' AND EXISTS (
        SELECT 1 FROM "commission_payments" cp WHERE cp."id" = p_entity_id AND cp."createdById" <> p_user)))
    WHEN p_type IN ('SALARY_SHEET', 'SALARY_SHEET_REVERSAL') THEN dms_approver_can(p_user, 'salary', 'APPROVE')
    WHEN p_type = 'SALARY_PAYMENT_REVERSAL' THEN dms_approver_can(p_user, 'salary', 'APPROVE') AND (
      p_entity_id IS NULL OR (p_entity = 'SalaryPayment' AND EXISTS (
        SELECT 1 FROM "salary_payments" sp WHERE sp."id" = p_entity_id AND sp."createdById" <> p_user
           AND dms_employee_of_user(p_user) IS DISTINCT FROM sp."employeeId")))
    ELSE true
  END
$$ LANGUAGE sql STABLE;

-- ---------- 6. No TRUNCATE (as migration 20261219000900) ------------------------------------------------------------
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "commission_payment_reversals" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
