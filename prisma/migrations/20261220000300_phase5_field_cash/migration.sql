-- =============================================================================
-- Phase 5 Step 3 (docs/PHASE5_PLAN.md M2): field collections, SR/DSR deposits, cash-shortage write-offs and
-- commission offsets, with the collection rep rule for every collection (C1, D3). Forward-only; no existing row is
-- changed. sales_payments."moneyAccountId" becomes nullable: a posted field collection is a money receipt whose
-- debit goes to 1250 SR/DSR Receivable instead of a cash / bank / mobile account (checked below).
-- =============================================================================


-- CreateEnum
CREATE TYPE "FieldCollectionStatus" AS ENUM ('PENDING', 'POSTED', 'CANCELLED', 'REVERSED');

-- CreateEnum
CREATE TYPE "SrDocStatus" AS ENUM ('PENDING', 'POSTED', 'REJECTED');

-- AlterTable
ALTER TABLE "sales_payments" ALTER COLUMN "moneyAccountId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "field_collections" (
    "id" TEXT NOT NULL,
    "entryNo" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "customerId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "entryRepId" TEXT NOT NULL,
    "saleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reference" TEXT,
    "note" TEXT,
    "status" "FieldCollectionStatus" NOT NULL DEFAULT 'PENDING',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "postedById" TEXT,
    "postedAt" TIMESTAMP(3),
    "paymentId" TEXT,
    "cancelledById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "reversedById" TEXT,
    "reversedAt" TIMESTAMP(3),
    "reversalReason" TEXT,
    "reversalApprovalId" TEXT,
    "reversalEntryId" TEXT,

    CONSTRAINT "field_collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sr_deposits" (
    "id" TEXT NOT NULL,
    "depositNo" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "repId" TEXT NOT NULL,
    "moneyAccountId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "status" "JournalStatus" NOT NULL DEFAULT 'POSTED',
    "journalEntryId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversedById" TEXT,
    "reversedAt" TIMESTAMP(3),
    "reversalReason" TEXT,
    "reversalApprovalId" TEXT,
    "reversalEntryId" TEXT,

    CONSTRAINT "sr_deposits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sr_write_offs" (
    "id" TEXT NOT NULL,
    "writeOffNo" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "repId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "SrDocStatus" NOT NULL DEFAULT 'PENDING',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvalId" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "journalEntryId" TEXT,

    CONSTRAINT "sr_write_offs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commission_offsets" (
    "id" TEXT NOT NULL,
    "offsetNo" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "repId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "SrDocStatus" NOT NULL DEFAULT 'PENDING',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvalId" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "journalEntryId" TEXT,

    CONSTRAINT "commission_offsets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "field_collections_entryNo_key" ON "field_collections"("entryNo");

-- CreateIndex
CREATE UNIQUE INDEX "field_collections_paymentId_key" ON "field_collections"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "field_collections_reversalApprovalId_key" ON "field_collections"("reversalApprovalId");

-- CreateIndex
CREATE UNIQUE INDEX "field_collections_reversalEntryId_key" ON "field_collections"("reversalEntryId");

-- CreateIndex
CREATE INDEX "field_collections_entryRepId_status_idx" ON "field_collections"("entryRepId", "status");

-- CreateIndex
CREATE INDEX "field_collections_customerId_date_idx" ON "field_collections"("customerId", "date");

-- CreateIndex
CREATE INDEX "field_collections_createdById_idx" ON "field_collections"("createdById");

-- CreateIndex
CREATE UNIQUE INDEX "sr_deposits_depositNo_key" ON "sr_deposits"("depositNo");

-- CreateIndex
CREATE UNIQUE INDEX "sr_deposits_journalEntryId_key" ON "sr_deposits"("journalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "sr_deposits_reversalApprovalId_key" ON "sr_deposits"("reversalApprovalId");

-- CreateIndex
CREATE UNIQUE INDEX "sr_deposits_reversalEntryId_key" ON "sr_deposits"("reversalEntryId");

-- CreateIndex
CREATE INDEX "sr_deposits_repId_date_idx" ON "sr_deposits"("repId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "sr_write_offs_writeOffNo_key" ON "sr_write_offs"("writeOffNo");

-- CreateIndex
CREATE UNIQUE INDEX "sr_write_offs_approvalId_key" ON "sr_write_offs"("approvalId");

-- CreateIndex
CREATE UNIQUE INDEX "sr_write_offs_journalEntryId_key" ON "sr_write_offs"("journalEntryId");

-- CreateIndex
CREATE INDEX "sr_write_offs_repId_date_idx" ON "sr_write_offs"("repId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "commission_offsets_offsetNo_key" ON "commission_offsets"("offsetNo");

-- CreateIndex
CREATE UNIQUE INDEX "commission_offsets_approvalId_key" ON "commission_offsets"("approvalId");

-- CreateIndex
CREATE UNIQUE INDEX "commission_offsets_journalEntryId_key" ON "commission_offsets"("journalEntryId");

-- CreateIndex
CREATE INDEX "commission_offsets_repId_date_idx" ON "commission_offsets"("repId", "date");

-- AddForeignKey
ALTER TABLE "field_collections" ADD CONSTRAINT "field_collections_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_collections" ADD CONSTRAINT "field_collections_entryRepId_fkey" FOREIGN KEY ("entryRepId") REFERENCES "sales_representatives"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_collections" ADD CONSTRAINT "field_collections_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "sales_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_collections" ADD CONSTRAINT "field_collections_reversalEntryId_fkey" FOREIGN KEY ("reversalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sr_deposits" ADD CONSTRAINT "sr_deposits_repId_fkey" FOREIGN KEY ("repId") REFERENCES "sales_representatives"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sr_deposits" ADD CONSTRAINT "sr_deposits_moneyAccountId_fkey" FOREIGN KEY ("moneyAccountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sr_deposits" ADD CONSTRAINT "sr_deposits_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sr_deposits" ADD CONSTRAINT "sr_deposits_reversalEntryId_fkey" FOREIGN KEY ("reversalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sr_write_offs" ADD CONSTRAINT "sr_write_offs_repId_fkey" FOREIGN KEY ("repId") REFERENCES "sales_representatives"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sr_write_offs" ADD CONSTRAINT "sr_write_offs_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_offsets" ADD CONSTRAINT "commission_offsets_repId_fkey" FOREIGN KEY ("repId") REFERENCES "sales_representatives"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_offsets" ADD CONSTRAINT "commission_offsets_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------- Plain checks -------------------------------------------------------------------------
ALTER TABLE "field_collections" ADD CONSTRAINT "fc_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "field_collections" ADD CONSTRAINT "fc_sale_ids" CHECK ("saleIds" IS NOT NULL);
ALTER TABLE "field_collections" ADD CONSTRAINT "fc_state" CHECK (
  CASE "status"
    WHEN 'PENDING' THEN "postedById" IS NULL AND "paymentId" IS NULL AND "cancelledById" IS NULL AND "reversedById" IS NULL AND "reversalEntryId" IS NULL
    WHEN 'POSTED' THEN "postedById" IS NOT NULL AND "postedAt" IS NOT NULL AND "paymentId" IS NOT NULL AND "cancelledById" IS NULL AND "reversedById" IS NULL AND "reversalEntryId" IS NULL
    WHEN 'CANCELLED' THEN "postedById" IS NULL AND "paymentId" IS NULL AND "cancelledById" IS NOT NULL AND "cancelledAt" IS NOT NULL
                          AND btrim(COALESCE("cancelReason", '')) <> '' AND "reversedById" IS NULL
    WHEN 'REVERSED' THEN "postedById" IS NOT NULL AND "paymentId" IS NOT NULL AND "reversedById" IS NOT NULL AND "reversedAt" IS NOT NULL
                         AND btrim(COALESCE("reversalReason", '')) <> '' AND "reversalEntryId" IS NOT NULL
  END);
ALTER TABLE "sr_deposits" ADD CONSTRAINT "srd_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "sr_deposits" ADD CONSTRAINT "srd_reversal_link" CHECK (
  ("status" = 'REVERSED') = ("reversalEntryId" IS NOT NULL)
  AND ("status" = 'POSTED' OR ("reversedById" IS NOT NULL AND "reversedAt" IS NOT NULL AND btrim(COALESCE("reversalReason", '')) <> '')));
ALTER TABLE "sr_write_offs" ADD CONSTRAINT "swo_amount_reason" CHECK ("amount" > 0 AND btrim("reason") <> '');
ALTER TABLE "sr_write_offs" ADD CONSTRAINT "swo_state" CHECK (
  ("status" = 'POSTED') = ("journalEntryId" IS NOT NULL)
  AND ("status" = 'PENDING') = ("decidedById" IS NULL)
  AND ("status" = 'PENDING' OR ("approvalId" IS NOT NULL AND "decidedAt" IS NOT NULL)));
ALTER TABLE "commission_offsets" ADD CONSTRAINT "cof_amount_reason" CHECK ("amount" > 0 AND btrim("reason") <> '');
ALTER TABLE "commission_offsets" ADD CONSTRAINT "cof_state" CHECK (
  ("status" = 'POSTED') = ("journalEntryId" IS NOT NULL)
  AND ("status" = 'PENDING') = ("decidedById" IS NULL)
  AND ("status" = 'PENDING' OR ("approvalId" IS NOT NULL AND "decidedAt" IS NOT NULL)));

-- ---------- Helpers ------------------------------------------------------------------------------
-- The SR/DSR a login is linked to (SR self-service, P5-Q5); the Super Admin is never a self-service account.
CREATE OR REPLACE FUNCTION dms_rep_of_user(p_user TEXT) RETURNS TEXT AS $$
  SELECT s."id" FROM "users" u JOIN "roles" r ON r."id" = u."roleId"
    JOIN "sales_representatives" s ON s."employeeId" = u."employeeId"
   WHERE u."id" = p_user AND r."code" <> 'SUPER_ADMIN'
$$ LANGUAGE sql STABLE;

-- Both sr:APPROVE and accounting:APPROVE (B3, C3, E1, F1).
CREATE OR REPLACE FUNCTION dms_sr_accounting_approver(p_user TEXT) RETURNS BOOLEAN AS $$
  SELECT dms_approver_can(p_user, 'sr', 'APPROVE') AND dms_approver_can(p_user, 'accounting', 'APPROVE')
$$ LANGUAGE sql STABLE;

-- Balance of a rep on 1250 (debit − credit) or 2300 (credit − debit), from journal lines only.
CREATE OR REPLACE FUNCTION dms_rep_balance(p_rep TEXT, p_key TEXT) RETURNS NUMERIC AS $$
  SELECT COALESCE(SUM(CASE WHEN p_key = 'SR_RECEIVABLE' THEN l."debit" - l."credit" ELSE l."credit" - l."debit" END), 0)
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
   WHERE l."salesRepId" = p_rep AND c."systemKey" = p_key
$$ LANGUAGE sql STABLE;

-- ---------- Every collection takes the customer's active SR/DSR (C1, D3) --------------------------
-- Office collections, payments at sale and field collections alike: the rep on a new money receipt is the customer's
-- active assignment at that moment (none for a customer without a rep); no other rep can be written. The customer row
-- is locked, so a concurrent reassignment waits for this posting.
CREATE OR REPLACE FUNCTION dms_check_payment_rep() RETURNS trigger AS $$
BEGIN
  PERFORM 1 FROM "customers" WHERE "id" = NEW."customerId" FOR UPDATE;
  IF NEW."collectedByRepId" IS DISTINCT FROM dms_active_rep(NEW."customerId") THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: a collection takes the customer''s assigned SR/DSR at posting; no other SR/DSR can be recorded'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sales_payments_rep" BEFORE INSERT ON "sales_payments"
  FOR EACH ROW EXECUTE FUNCTION dms_check_payment_rep();

-- A receipt without a money account is a posted field collection and nothing else; its journal is the field
-- collection's (Dr 1250 rep / Cr AR customer), and it is reversed only together with its field collection (E1).
-- Checked at COMMIT, when both rows are in place.
CREATE OR REPLACE FUNCTION dms_check_field_payment() RETURNS trigger AS $$
DECLARE p RECORD; f RECORD; v_src TEXT; v_ok BOOLEAN;
BEGIN
  SELECT * INTO p FROM "sales_payments" WHERE "id" = NEW."id";
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO f FROM "field_collections" WHERE "paymentId" = p."id";
  IF NOT FOUND THEN
    IF p."moneyAccountId" IS NULL THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: a collection without a money account must be a posted field collection' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
  END IF;
  SELECT "source"::text INTO v_src FROM "journal_entries" WHERE "id" = p."journalEntryId";
  SELECT COUNT(*) = 2
     AND bool_or(c."systemKey" = 'SR_RECEIVABLE' AND l."debit" = p."amount" AND l."credit" = 0 AND l."salesRepId" = f."entryRepId")
     AND bool_or(c."systemKey" = 'AR' AND l."credit" = p."amount" AND l."debit" = 0 AND l."customerId" = p."customerId")
    INTO v_ok
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE l."journalEntryId" = p."journalEntryId";
  IF p."moneyAccountId" IS NOT NULL OR p."atSaleId" IS NOT NULL OR v_src IS DISTINCT FROM 'SR_COLLECTION' OR NOT COALESCE(v_ok, false)
     OR p."customerId" <> f."customerId" OR p."amount" <> f."amount" OR p."collectedByRepId" IS DISTINCT FROM f."entryRepId" THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: a field collection''s receipt must be Dr SR/DSR Receivable (its rep) / Cr Accounts Receivable (its customer) for its amount'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (p."status" = 'REVERSED') <> (f."status" = 'REVERSED') THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: a field collection and its receipt are reversed together' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "sales_payments_field_check"
  AFTER INSERT OR UPDATE ON "sales_payments"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_field_payment();

-- ---------- Field collections (B3, C1, C2, D1, E1, E2, F1) ---------------------------------------
CREATE OR REPLACE FUNCTION dms_guard_field_collection() RETURNS trigger AS $$
DECLARE p RECORD; v_walk BOOLEAN; v_self TEXT; v_active TEXT; v_entry TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: field collections are never deleted; cancel a pending one or reverse a posted one'
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: a field collection is entered as pending' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT dms_approver_can(NEW."createdById", 'field_collections', 'CREATE') THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: the user cannot enter field collections' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM 1 FROM "customers" WHERE "id" = NEW."customerId" FOR UPDATE;
    SELECT "isWalkIn" INTO v_walk FROM "customers" WHERE "id" = NEW."customerId";
    IF v_walk THEN
      RAISE EXCEPTION 'DMS_WALKIN: the Walk-in Customer has no field collections' USING ERRCODE = 'check_violation';
    END IF;
    -- D1: the rep recorded at entry is the customer's assigned rep at that moment.
    IF NEW."entryRepId" IS DISTINCT FROM dms_active_rep(NEW."customerId") THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: a field collection records the customer''s assigned SR/DSR at entry' USING ERRCODE = 'check_violation';
    END IF;
    -- B3: an SR self-service account enters field collections only for its own assigned customers.
    v_self := dms_rep_of_user(NEW."createdById");
    IF v_self IS NOT NULL AND v_self <> NEW."entryRepId" THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: an SR/DSR enters field collections only for their own assigned customers' USING ERRCODE = 'check_violation';
    END IF;
    NEW."createdAt" := clock_timestamp();
    RETURN NEW;
  END IF;

  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF OLD."status" IN ('CANCELLED', 'REVERSED') THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a cancelled or reversed field collection never changes' USING ERRCODE = 'check_violation';
  END IF;

  IF OLD."status" = 'PENDING' AND NEW."status" = 'POSTED' THEN
    IF (to_jsonb(NEW) - ARRAY['status', 'postedById', 'postedAt', 'paymentId'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'postedById', 'postedAt', 'paymentId']) THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: posting changes only the status, poster and receipt of a field collection' USING ERRCODE = 'check_violation';
    END IF;
    -- C2: entry and posting are separate duties.
    IF NEW."postedById" = NEW."createdById" THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: the user who entered a field collection cannot post it' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT dms_approver_can(NEW."postedById", 'sr', 'POST') THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: posting a field collection needs sr:POST' USING ERRCODE = 'check_violation';
    END IF;
    -- D1 and C1: the customer is still assigned to the entry rep (customer row locked against a concurrent reassignment).
    PERFORM 1 FROM "customers" WHERE "id" = NEW."customerId" FOR UPDATE;
    IF NEW."entryRepId" IS DISTINCT FROM dms_active_rep(NEW."customerId") THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: the customer''s SR/DSR changed after this field collection was entered; cancel it and enter a new one'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO p FROM "sales_payments" WHERE "id" = NEW."paymentId";
    IF NOT FOUND OR p."status" <> 'POSTED' OR p."customerId" <> NEW."customerId" OR p."amount" <> NEW."amount"
       OR p."collectedByRepId" IS DISTINCT FROM NEW."entryRepId" OR p."moneyAccountId" IS NOT NULL
       OR EXISTS (SELECT 1 FROM "field_collections" o WHERE o."paymentId" = NEW."paymentId" AND o."id" <> NEW."id") THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: a posted field collection needs its own receipt for the same customer, amount and SR/DSR'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW."postedAt" := clock_timestamp();
    RETURN NEW;
  END IF;

  IF OLD."status" = 'PENDING' AND NEW."status" = 'CANCELLED' THEN
    IF (to_jsonb(NEW) - ARRAY['status', 'cancelledById', 'cancelledAt', 'cancelReason'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'cancelledById', 'cancelledAt', 'cancelReason']) THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: cancelling changes only the status and the cancellation details' USING ERRCODE = 'check_violation';
    END IF;
    -- E2: the entry creator, or any sr:POST user.
    IF NEW."cancelledById" <> NEW."createdById" AND NOT dms_approver_can(NEW."cancelledById", 'sr', 'POST') THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: a pending field collection is cancelled by the user who entered it or by a user with sr:POST'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW."cancelledAt" := clock_timestamp();
    RETURN NEW;
  END IF;

  IF OLD."status" = 'POSTED' AND NEW."status" = 'REVERSED' THEN
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedById', 'reversedAt', 'reversalReason', 'reversalApprovalId', 'reversalEntryId'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'reversedById', 'reversedAt', 'reversalReason', 'reversalApprovalId', 'reversalEntryId']) THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: reversing changes only the status and the reversal details' USING ERRCODE = 'check_violation';
    END IF;
    SELECT "journalEntryId" INTO v_entry FROM "sales_payments" WHERE "id" = NEW."paymentId";
    IF NOT EXISTS (SELECT 1 FROM "journal_entries" WHERE "id" = NEW."reversalEntryId" AND "reversalOfId" = v_entry) THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: a field collection is reversed by the reversal of its own journal' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."reversalApprovalId" IS NULL THEN
      -- E1, F1: direct reversal at or below the threshold, by a user holding both permissions who did not post it.
      IF NEW."amount" > dms_approval_threshold() THEN
        RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: reversing this field collection needs an independent approval' USING ERRCODE = 'check_violation';
      END IF;
      IF NOT dms_sr_accounting_approver(NEW."reversedById") THEN
        RAISE EXCEPTION 'DMS_SR_INVALID: reversing a field collection needs sr:APPROVE and accounting:APPROVE' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW."reversedById" = OLD."postedById" THEN
        RAISE EXCEPTION 'DMS_SR_INVALID: the user who posted a field collection cannot reverse it directly' USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NOT dms_approval_ok(NEW."reversalApprovalId", 'FIELD_COLLECTION_REVERSAL', ARRAY[NEW."id"], false) THEN
      RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: the field collection reversal has no approved request' USING ERRCODE = 'check_violation';
    END IF;
    NEW."reversedAt" := clock_timestamp();
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'DMS_IMMUTABLE: a field collection moves only pending → posted / cancelled, then posted → reversed'
    USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "field_collections_guard" BEFORE INSERT OR UPDATE OR DELETE ON "field_collections"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_field_collection();

-- The receipt and the field collection agree at COMMIT (see dms_check_field_payment).
CREATE OR REPLACE FUNCTION dms_check_field_collection_receipt() RETURNS trigger AS $$
DECLARE v_pay_status TEXT;
BEGIN
  IF NEW."paymentId" IS NULL THEN RETURN NULL; END IF;
  SELECT "status"::text INTO v_pay_status FROM "sales_payments" WHERE "id" = NEW."paymentId";
  IF (v_pay_status = 'REVERSED') <> (NEW."status" = 'REVERSED') THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: a field collection and its receipt are reversed together' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "field_collections_receipt"
  AFTER UPDATE ON "field_collections"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_field_collection_receipt();

-- ---------- SR/DSR deposits (M2, C3, D2) --------------------------------------------------------
CREATE OR REPLACE FUNCTION dms_guard_sr_deposit() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: deposits are never deleted; reverse them instead' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'POSTED' OR NEW."reversedById" IS NOT NULL OR NEW."reversalEntryId" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: a deposit is recorded as posted' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT dms_approver_can(NEW."createdById", 'sr', 'POST') THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: posting a deposit needs sr:POST' USING ERRCODE = 'check_violation';
    END IF;
    NEW."createdAt" := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF NOT (OLD."status" = 'POSTED' AND NEW."status" = 'REVERSED')
     OR (to_jsonb(NEW) - ARRAY['status', 'reversedById', 'reversedAt', 'reversalReason', 'reversalApprovalId', 'reversalEntryId'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'reversedById', 'reversedAt', 'reversalReason', 'reversalApprovalId', 'reversalEntryId']) THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a deposit can only be reversed' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "journal_entries" WHERE "id" = NEW."reversalEntryId" AND "reversalOfId" = OLD."journalEntryId") THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: a deposit is reversed by the reversal of its own journal' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."reversalApprovalId" IS NULL THEN
    -- D2: direct at or below the threshold, by a user holding both permissions who did not post the deposit.
    IF NEW."amount" > dms_approval_threshold() THEN
      RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: reversing this deposit needs an independent approval' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT dms_sr_accounting_approver(NEW."reversedById") THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: reversing a deposit needs sr:APPROVE and accounting:APPROVE' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."reversedById" = OLD."createdById" THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: the user who posted a deposit cannot reverse it directly' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NOT dms_approval_ok(NEW."reversalApprovalId", 'SR_DEPOSIT_REVERSAL', ARRAY[NEW."id"], false) THEN
    RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: the deposit reversal has no approved request' USING ERRCODE = 'check_violation';
  END IF;
  NEW."reversedAt" := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sr_deposits_guard" BEFORE INSERT OR UPDATE OR DELETE ON "sr_deposits"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_sr_deposit();

-- The deposit's journal: Dr its money account / Cr 1250 of its rep, for its amount (checked at COMMIT).
CREATE OR REPLACE FUNCTION dms_check_sr_deposit_journal() RETURNS trigger AS $$
DECLARE v_ok BOOLEAN; v_coa TEXT; v_src TEXT; v_sid TEXT;
BEGIN
  SELECT "coaId" INTO v_coa FROM "accounts" WHERE "id" = NEW."moneyAccountId";
  SELECT "source"::text, "sourceId" INTO v_src, v_sid FROM "journal_entries" WHERE "id" = NEW."journalEntryId";
  SELECT COUNT(*) = 2
     AND bool_or(l."accountId" = v_coa AND l."debit" = NEW."amount" AND l."credit" = 0)
     AND bool_or(c."systemKey" = 'SR_RECEIVABLE' AND l."credit" = NEW."amount" AND l."debit" = 0 AND l."salesRepId" = NEW."repId")
    INTO v_ok
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE l."journalEntryId" = NEW."journalEntryId";
  IF v_src IS DISTINCT FROM 'SR_DEPOSIT' OR v_sid IS DISTINCT FROM NEW."id" OR NOT COALESCE(v_ok, false) THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: a deposit''s journal must be Dr its money account / Cr SR/DSR Receivable (its rep) for its amount'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "sr_deposits_journal"
  AFTER INSERT ON "sr_deposits"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_sr_deposit_journal();

-- ---------- Shortage write-offs and commission offsets (P5-Q7, B3, B7) ---------------------------
-- Requested (sr:POST) as PENDING; posted only through an approved request decided by another user who holds both
-- sr:APPROVE and accounting:APPROVE (dms_may_decide), or rejected. Never changed afterwards, never deleted.
CREATE OR REPLACE FUNCTION dms_guard_sr_approval_doc() RETURNS trigger AS $$
DECLARE v_type TEXT := TG_ARGV[0]; a RECORD; v_expect TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: write-offs and commission offsets are never deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' OR NEW."journalEntryId" IS NOT NULL OR NEW."approvalId" IS NOT NULL OR NEW."decidedById" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: a write-off or commission offset starts pending, without a decision' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT dms_approver_can(NEW."createdById", 'sr', 'POST') THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: requesting a write-off or commission offset needs sr:POST' USING ERRCODE = 'check_violation';
    END IF;
    NEW."createdAt" := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF OLD."status" <> 'PENDING' OR NEW."status" = 'PENDING'
     OR (to_jsonb(NEW) - ARRAY['status', 'approvalId', 'decidedById', 'decidedAt', 'journalEntryId'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'approvalId', 'decidedById', 'decidedAt', 'journalEntryId']) THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a decided write-off or commission offset never changes' USING ERRCODE = 'check_violation';
  END IF;
  v_expect := CASE NEW."status"::text WHEN 'POSTED' THEN 'APPROVED' ELSE 'REJECTED' END;
  SELECT * INTO a FROM "approval_requests" WHERE "id" = NEW."approvalId";
  IF NOT FOUND OR a."type"::text <> v_type OR a."entityId" <> NEW."id" OR a."decidedById" IS DISTINCT FROM NEW."decidedById"
     OR a."status"::text <> v_expect
     OR (NEW."status" = 'POSTED' AND NOT dms_approval_ok(NEW."approvalId", v_type, ARRAY[NEW."id"], false)) THEN
    RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: a write-off or commission offset is decided only through its own approval request'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW."decidedAt" := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sr_write_offs_guard" BEFORE INSERT OR UPDATE OR DELETE ON "sr_write_offs"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_sr_approval_doc('SR_SHORTAGE_WRITE_OFF');
CREATE TRIGGER "commission_offsets_guard" BEFORE INSERT OR UPDATE OR DELETE ON "commission_offsets"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_sr_approval_doc('COMMISSION_OFFSET');

-- Journals (checked at COMMIT): write-off Dr 6860 SR/DSR Cash Shortage Write-off / Cr 1250 rep (B7);
-- offset Dr 2300 rep / Cr 1250 rep, and never above the rep's Commission Payable (P5-Q7).
CREATE OR REPLACE FUNCTION dms_check_sr_approval_doc_journal() RETURNS trigger AS $$
DECLARE v_debit_key TEXT := TG_ARGV[0]; v_source TEXT := TG_ARGV[1]; v_ok BOOLEAN; v_src TEXT; v_sid TEXT;
BEGIN
  IF NEW."status" <> 'POSTED' THEN RETURN NULL; END IF;
  SELECT "source"::text, "sourceId" INTO v_src, v_sid FROM "journal_entries" WHERE "id" = NEW."journalEntryId";
  SELECT COUNT(*) = 2
     AND bool_or(c."systemKey" = v_debit_key AND l."debit" = NEW."amount" AND l."credit" = 0
                 AND (v_debit_key <> 'COMMISSION_PAYABLE' OR l."salesRepId" = NEW."repId"))
     AND bool_or(c."systemKey" = 'SR_RECEIVABLE' AND l."credit" = NEW."amount" AND l."debit" = 0 AND l."salesRepId" = NEW."repId")
    INTO v_ok
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE l."journalEntryId" = NEW."journalEntryId";
  IF v_src IS DISTINCT FROM v_source OR v_sid IS DISTINCT FROM NEW."id" OR NOT COALESCE(v_ok, false) THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: the journal of a write-off or commission offset does not match the document' USING ERRCODE = 'check_violation';
  END IF;
  IF v_debit_key = 'COMMISSION_PAYABLE' THEN
    PERFORM 1 FROM "sales_representatives" WHERE "id" = NEW."repId" FOR UPDATE;
    IF dms_rep_balance(NEW."repId", 'COMMISSION_PAYABLE') < 0 THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: a commission offset cannot exceed the SR/DSR''s commission payable' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "sr_write_offs_journal"
  AFTER UPDATE ON "sr_write_offs"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_sr_approval_doc_journal('SR_SHORTAGE_WRITE_OFF', 'SR_WRITE_OFF');
CREATE CONSTRAINT TRIGGER "commission_offsets_journal"
  AFTER UPDATE ON "commission_offsets"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_sr_approval_doc_journal('COMMISSION_PAYABLE', 'COMMISSION_OFFSET');

-- ---------- A rep's SR/DSR Receivable never goes below zero (M2, E1) --------------------------------
-- Checked at COMMIT for every rep touched by a new 1250 line. The rep row is locked first, so two transactions
-- crediting the same rep (two deposits for the last taka, a deposit and a collection reversal) are checked one after
-- the other and cannot both pass.
CREATE OR REPLACE FUNCTION dms_check_sr_receivable_floor() RETURNS trigger AS $$
DECLARE v_key TEXT;
BEGIN
  IF NEW."salesRepId" IS NULL OR NEW."credit" = 0 THEN RETURN NULL; END IF;
  SELECT "systemKey" INTO v_key FROM "chart_of_accounts" WHERE "id" = NEW."accountId";
  IF v_key IS DISTINCT FROM 'SR_RECEIVABLE' THEN RETURN NULL; END IF;
  PERFORM 1 FROM "sales_representatives" WHERE "id" = NEW."salesRepId" FOR UPDATE;
  IF dms_rep_balance(NEW."salesRepId", 'SR_RECEIVABLE') < 0 THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: the SR/DSR Receivable of an SR/DSR cannot go below zero' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "jel_sr_receivable_floor"
  AFTER INSERT ON "journal_entry_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_sr_receivable_floor();
