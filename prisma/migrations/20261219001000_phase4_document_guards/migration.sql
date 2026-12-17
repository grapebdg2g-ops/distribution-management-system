-- Phase 4 Step 11 (owner's approval of 16-12-2026): database guards for the posted Phase 2 documents.
-- Until now posted purchases, purchase returns, supplier payments, stock adjustments and stock counts
-- were protected by the application only; their journal entries and stock movements were already
-- immutable in the database. These triggers enforce the same rules in the database, so plain SQL
-- cannot change or delete a posted document either. Forward-only: no earlier migration is changed,
-- existing rows are not touched, and every rule matches what the application already does:
--   * documents are created as drafts (supplier payments: posted at once); drafts and their lines
--     may be edited and deleted freely;
--   * a posted purchase changes only POSTED -> REVERSED (after its journal entry is reversed) and its
--     derived payment status; a supplier payment only POSTED -> REVERSED (after its journal entry is
--     reversed); posted purchase returns, stock adjustments and stock counts never change;
--   * posted documents are never deleted, and lines change only while their document is a draft;
--   * a stock adjustment posts only with an approved request decided by someone other than the
--     requester (maker-checker), and a stock count posts only with its posted adjustment or with no
--     variance;
--   * payment allocations are history: never changed or deleted;
--   * TRUNCATE is refused on all of these tables.
-- Limitation (docs/DATABASE.md §11): the application's database role owns the tables, so a person
-- holding that role's credentials could still switch triggers off with ALTER TABLE. These guards stop
-- mistakes and direct-SQL edits through normal statements; they are not tamper-proof against the
-- table owner. A separate runtime role without ownership is planned for deployment (Phase 6).

-- ============================ PURCHASES =====================================================
CREATE OR REPLACE FUNCTION dms_guard_purchase() RETURNS trigger AS $$
DECLARE
  je_status TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: a purchase is created as a draft and posted by the application' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: a posted purchase cannot be deleted; reverse it or record a purchase return';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" = 'DRAFT' THEN
    IF NEW."status" = 'REVERSED' THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: a draft purchase cannot be reversed' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'POSTED' AND (NEW."postedById" IS NULL OR NEW."postedAt" IS NULL) THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: a posted purchase records who posted it and when' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'paymentStatus' - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'paymentStatus' - 'updatedAt') THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a posted purchase cannot be changed; reverse it or record a purchase return';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT (OLD."status" = 'POSTED' AND NEW."status" = 'REVERSED') THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: a posted purchase can only be reversed';
    END IF;
    IF OLD."journalEntryId" IS NOT NULL THEN
      SELECT "status"::text INTO je_status FROM "journal_entries" WHERE "id" = OLD."journalEntryId";
      IF je_status IS DISTINCT FROM 'REVERSED' THEN
        RAISE EXCEPTION 'DMS_IMMUTABLE: a purchase is marked reversed only after its journal entry is reversed';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "purchases_guard" BEFORE INSERT OR UPDATE OR DELETE ON "purchases"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_purchase();

-- ============================ PURCHASE RETURNS, STOCK ADJUSTMENTS, STOCK COUNTS ============
-- Created as drafts; a draft may change freely and be deleted; once it leaves DRAFT the row never
-- changes again and is never deleted (none of them has a reversal).
-- TG_ARGV[0] = a label for messages.
CREATE OR REPLACE FUNCTION dms_guard_posted_document() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: a % is created as a draft and posted by the application', TG_ARGV[0] USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: a posted % cannot be deleted', TG_ARGV[0];
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" <> 'DRAFT' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a posted % cannot be changed; record a new document instead', TG_ARGV[0];
  END IF;
  IF OLD."status" = 'DRAFT' AND NEW."status" = 'REVERSED' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a draft % cannot be reversed', TG_ARGV[0] USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "purchase_returns_guard" BEFORE INSERT OR UPDATE OR DELETE ON "purchase_returns"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_posted_document('purchase return');
CREATE TRIGGER "stock_adjustments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "stock_adjustments"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_posted_document('stock adjustment');
CREATE TRIGGER "stock_counts_guard" BEFORE INSERT OR UPDATE OR DELETE ON "stock_counts"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_posted_document('stock count');

-- Stock adjustment maker-checker. Checked at commit, because the application posts the adjustment
-- and then marks its request approved in the same transaction: a posted adjustment has an approver
-- (who is not its maker, CHECK "adj_not_self_approved") and an APPROVED request decided by that
-- approver, who did not ask for it.
CREATE OR REPLACE FUNCTION dms_check_adjustment_posting() RETURNS trigger AS $$
DECLARE
  a RECORD;
BEGIN
  SELECT * INTO a FROM "stock_adjustments" WHERE "id" = NEW."id";
  IF NOT FOUND OR a."status" <> 'POSTED' THEN RETURN NULL; END IF;
  IF a."approvedById" IS NULL OR a."approvedAt" IS NULL OR NOT EXISTS (
       SELECT 1 FROM "approval_requests" r
        WHERE r."type" = 'STOCK_ADJUSTMENT' AND r."entity" = 'StockAdjustment' AND r."entityId" = a."id"
          AND r."status" = 'APPROVED' AND r."decidedById" = a."approvedById" AND r."requestedById" <> r."decidedById") THEN
    RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: a stock adjustment posts only with an approved request decided by another user' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "stock_adjustments_check_posting"
  AFTER UPDATE ON "stock_adjustments" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD."status" = 'DRAFT' AND NEW."status" = 'POSTED')
  EXECUTE FUNCTION dms_check_adjustment_posting();

-- A stock count posts with its posted adjustment, or with no variance at all (nothing to adjust).
CREATE OR REPLACE FUNCTION dms_check_count_posting() RETURNS trigger AS $$
DECLARE
  adj_status TEXT;
BEGIN
  IF NEW."adjustmentId" IS NOT NULL THEN
    SELECT "status"::text INTO adj_status FROM "stock_adjustments" WHERE "id" = NEW."adjustmentId";
    IF adj_status IS DISTINCT FROM 'POSTED' THEN
      RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: a stock count posts only after its adjustment is approved and posted' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM "stock_count_items" i WHERE i."countId" = NEW."id" AND i."countedQty" <> i."systemQty") THEN
    RAISE EXCEPTION 'DMS_APPROVAL_REQUIRED: a stock count with differences posts only through an approved adjustment' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "stock_counts_check_posting" BEFORE UPDATE ON "stock_counts"
  FOR EACH ROW WHEN (OLD."status" = 'DRAFT' AND NEW."status" = 'POSTED')
  EXECUTE FUNCTION dms_check_count_posting();

-- ============================ DOCUMENT LINES ================================================
-- Same rule as sales lines (migration 20261218000000): lines change only while the document is a draft.
CREATE TRIGGER "purchase_items_draft_only" BEFORE INSERT OR UPDATE OR DELETE ON "purchase_items"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_draft_child('purchases', 'purchaseId');
CREATE TRIGGER "purchase_costs_draft_only" BEFORE INSERT OR UPDATE OR DELETE ON "purchase_costs"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_draft_child('purchases', 'purchaseId');
CREATE TRIGGER "purchase_return_items_draft_only" BEFORE INSERT OR UPDATE OR DELETE ON "purchase_return_items"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_draft_child('purchase_returns', 'returnId');
CREATE TRIGGER "stock_adjustment_items_draft_only" BEFORE INSERT OR UPDATE OR DELETE ON "stock_adjustment_items"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_draft_child('stock_adjustments', 'adjustmentId');
CREATE TRIGGER "stock_count_items_draft_only" BEFORE INSERT OR UPDATE OR DELETE ON "stock_count_items"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_draft_child('stock_counts', 'countId');

-- ============================ SUPPLIER PAYMENTS AND ALLOCATIONS =============================
CREATE OR REPLACE FUNCTION dms_guard_purchase_payment() RETURNS trigger AS $$
DECLARE
  je_status TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'POSTED' THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: a supplier payment is recorded as posted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: supplier payments cannot be deleted; reverse them instead';
  END IF;
  IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status')
     OR NOT (OLD."status" = 'POSTED' AND NEW."status" = 'REVERSED') THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a supplier payment can only be reversed';
  END IF;
  SELECT "status"::text INTO je_status FROM "journal_entries" WHERE "id" = OLD."journalEntryId";
  IF je_status IS DISTINCT FROM 'REVERSED' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a supplier payment is marked reversed only after its journal entry is reversed';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "purchase_payments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "purchase_payments"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_purchase_payment();

-- Allocations are history (a reversed payment keeps them; dues ignore them).
CREATE TRIGGER "purchase_payment_allocations_immutable" BEFORE UPDATE OR DELETE ON "purchase_payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION dms_raise_immutable();

-- A new allocation joins a posted payment to a posted purchase of the same supplier.
CREATE OR REPLACE FUNCTION dms_check_purchase_allocation() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM "purchase_payments" pp JOIN "purchases" p ON p."id" = NEW."purchaseId"
        WHERE pp."id" = NEW."paymentId" AND pp."status" = 'POSTED' AND p."status" = 'POSTED' AND p."supplierId" = pp."supplierId") THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a payment is allocated only to a posted purchase of the same supplier' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "purchase_payment_allocations_check" BEFORE INSERT ON "purchase_payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION dms_check_purchase_allocation();

-- ============================ TRUNCATE ======================================================
-- Same statement trigger as migration 20261219000900.
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "purchases" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "purchase_items" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "purchase_costs" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "purchase_payments" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "purchase_payment_allocations" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "purchase_returns" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "purchase_return_items" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "stock_adjustments" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "stock_adjustment_items" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "stock_counts" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "stock_count_items" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
