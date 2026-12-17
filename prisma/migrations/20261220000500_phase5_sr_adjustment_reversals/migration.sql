-- =============================================================================
-- Phase 5 Step 3R (owner decision R1 and the §18.3 decisions, docs/PHASE5_PLAN.md §1.4c, §18).
--   * sr_adjustment_reversals: the separate compensating reversal document of a posted shortage write-off or
--     commission offset; the original document is never changed (§18.3 point 1, option A).
--   * dms_may_decide: the two new approval types join the "sr:APPROVE and accounting:APPROVE" group.
--   * jes_sr_reversal_linked: a REVERSAL of a Phase 5 field-collection receipt, deposit, write-off or offset entry
--     must be the reversal recorded by its own document (§18.3 point 5).
-- Forward-only; no existing row is changed; no existing migration is edited.
-- =============================================================================

CREATE TABLE "sr_adjustment_reversals" (
    "id" TEXT NOT NULL,
    "reversalNo" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "writeOffId" TEXT,
    "offsetId" TEXT,
    "repId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "reversalEntryId" TEXT NOT NULL,
    "approvalId" TEXT,
    "reversedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sr_adjustment_reversals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sr_adjustment_reversals_reversalNo_key" ON "sr_adjustment_reversals"("reversalNo");
CREATE UNIQUE INDEX "sr_adjustment_reversals_writeOffId_key" ON "sr_adjustment_reversals"("writeOffId");
CREATE UNIQUE INDEX "sr_adjustment_reversals_offsetId_key" ON "sr_adjustment_reversals"("offsetId");
CREATE UNIQUE INDEX "sr_adjustment_reversals_reversalEntryId_key" ON "sr_adjustment_reversals"("reversalEntryId");
CREATE UNIQUE INDEX "sr_adjustment_reversals_approvalId_key" ON "sr_adjustment_reversals"("approvalId");
CREATE INDEX "sr_adjustment_reversals_repId_date_idx" ON "sr_adjustment_reversals"("repId", "date");

ALTER TABLE "sr_adjustment_reversals" ADD CONSTRAINT "sr_adjustment_reversals_writeOffId_fkey" FOREIGN KEY ("writeOffId") REFERENCES "sr_write_offs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sr_adjustment_reversals" ADD CONSTRAINT "sr_adjustment_reversals_offsetId_fkey" FOREIGN KEY ("offsetId") REFERENCES "commission_offsets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sr_adjustment_reversals" ADD CONSTRAINT "sr_adjustment_reversals_repId_fkey" FOREIGN KEY ("repId") REFERENCES "sales_representatives"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sr_adjustment_reversals" ADD CONSTRAINT "sr_adjustment_reversals_reversalEntryId_fkey" FOREIGN KEY ("reversalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Exactly one original; a positive amount; a mandatory reason (R1 (2), (3)).
ALTER TABLE "sr_adjustment_reversals" ADD CONSTRAINT "sar_one_original" CHECK (("writeOffId" IS NULL) <> ("offsetId" IS NULL));
ALTER TABLE "sr_adjustment_reversals" ADD CONSTRAINT "sar_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "sr_adjustment_reversals" ADD CONSTRAINT "sar_reason" CHECK (length(btrim("reason")) >= 5);

-- ---------- Who may decide (mirror of canDecide in src/server/modules/approvals/service.ts) ----------------------
-- Identical to migration 20261220000100 except that SR_WRITE_OFF_REVERSAL and COMMISSION_OFFSET_REVERSAL join the
-- "sr:APPROVE and accounting:APPROVE" group (R1 (3), (6)). O1: maker ≠ checker is enforced by the approval trigger.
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
    WHEN p_type = 'SALARY_SHEET' THEN dms_approver_can(p_user, 'salary', 'APPROVE')
    ELSE true
  END
$$ LANGUAGE sql STABLE;

-- ---------- The reversal document (R1, §18.3) --------------------------------------------------------------------
-- Inserted only for a POSTED write-off / offset (row locked), once, with the same rep and amount, while the rep is
-- active (point 3), naming the mirror REVERSAL of the original's own journal entry (R1 (8)). Direct (no approval):
-- amount ≤ dms_approval_threshold(), by a holder of sr:APPROVE and accounting:APPROVE who is not the original poster —
-- the approver whose decision posted it (point 4). Above the threshold: an approved request of the matching type for
-- this original, decided by someone other than the requester (dms_approval_ok; O1 adds no further rule). Never
-- updated or deleted; the original row is never changed (its own guard, migration 20261220000300).
CREATE OR REPLACE FUNCTION dms_guard_sr_adjustment_reversal() RETURNS trigger AS $$
DECLARE
  v_status TEXT; v_rep TEXT; v_amount NUMERIC; v_entry TEXT; v_poster TEXT; v_orig_id TEXT; v_type TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: write-off and commission offset reversals are never deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a write-off or commission offset reversal never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."writeOffId" IS NOT NULL THEN
    SELECT "status"::text, "repId", "amount", "journalEntryId", "decidedById" INTO v_status, v_rep, v_amount, v_entry, v_poster
      FROM "sr_write_offs" WHERE "id" = NEW."writeOffId" FOR UPDATE;
    v_orig_id := NEW."writeOffId"; v_type := 'SR_WRITE_OFF_REVERSAL';
  ELSE
    SELECT "status"::text, "repId", "amount", "journalEntryId", "decidedById" INTO v_status, v_rep, v_amount, v_entry, v_poster
      FROM "commission_offsets" WHERE "id" = NEW."offsetId" FOR UPDATE;
    v_orig_id := NEW."offsetId"; v_type := 'COMMISSION_OFFSET_REVERSAL';
  END IF;
  IF v_status IS DISTINCT FROM 'POSTED' OR v_entry IS NULL THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: only a posted write-off or commission offset can be reversed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."repId" <> v_rep OR NEW."amount" <> v_amount THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: a reversal has the rep and amount of the document it reverses' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "sales_representatives" WHERE "id" = v_rep AND "status" = 'ACTIVE') THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: the SR/DSR is inactive; reactivate it before reversing' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "journal_entries" WHERE "id" = NEW."reversalEntryId" AND "reversalOfId" = v_entry AND "source" = 'REVERSAL') THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: a write-off or offset is reversed by the reversal of its own journal' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."approvalId" IS NULL THEN
    IF NEW."amount" > dms_approval_threshold() THEN
      RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: reversing this write-off or offset needs an independent approval' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT dms_sr_accounting_approver(NEW."reversedById") THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: reversing a write-off or offset needs sr:APPROVE and accounting:APPROVE' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."reversedById" = v_poster THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: the user who posted a write-off or offset cannot reverse it directly' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NOT dms_approval_ok(NEW."approvalId", v_type, ARRAY[v_orig_id], false) THEN
    RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: the write-off or offset reversal has no approved request' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sr_adjustment_reversals_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "sr_adjustment_reversals"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_sr_adjustment_reversal();

-- ---------- No unlinked reversal of a Phase 5 SR/DSR document entry (§18.3 point 5), checked at COMMIT ----------
-- A REVERSAL whose original entry came from a field-collection receipt (SR_COLLECTION), a deposit (SR_DEPOSIT), a
-- write-off (SR_WRITE_OFF) or a commission offset (COMMISSION_OFFSET) must be the reversal recorded by that
-- document (field_collections / sr_deposits / sr_adjustment_reversals), whose own guards check the threshold,
-- permissions, poster and approval. Phase 2–3 documents are not covered here (Phase 6 open item).
CREATE OR REPLACE FUNCTION dms_check_sr_reversal_linked() RETURNS trigger AS $$
DECLARE v_orig_source TEXT; v_ok BOOLEAN;
BEGIN
  IF NEW."source" <> 'REVERSAL' OR NEW."reversalOfId" IS NULL THEN RETURN NULL; END IF;
  SELECT "source"::text INTO v_orig_source FROM "journal_entries" WHERE "id" = NEW."reversalOfId";
  IF v_orig_source = 'SR_COLLECTION' THEN
    v_ok := EXISTS (SELECT 1 FROM "field_collections" WHERE "reversalEntryId" = NEW."id");
  ELSIF v_orig_source = 'SR_DEPOSIT' THEN
    v_ok := EXISTS (SELECT 1 FROM "sr_deposits" WHERE "reversalEntryId" = NEW."id");
  ELSIF v_orig_source IN ('SR_WRITE_OFF', 'COMMISSION_OFFSET') THEN
    v_ok := EXISTS (SELECT 1 FROM "sr_adjustment_reversals" WHERE "reversalEntryId" = NEW."id");
  ELSE
    RETURN NULL;
  END IF;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: an SR/DSR collection, deposit, write-off or offset entry is reversed only through its own document'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "jes_sr_reversal_linked"
  AFTER INSERT ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_sr_reversal_linked();
