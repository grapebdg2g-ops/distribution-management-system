-- Phase 3: sales, customers, collections, returns and orders (docs/PHASE3_PLAN.md, decisions Q1-Q10).
-- Adds a few columns and the database guards of plan §3. Nothing is renamed or dropped.

-- ============================ COLUMNS ======================================================
-- Each line's share of the invoice discount: needed for the below-cost rule and for returns (Q1, Q4, Q8).
ALTER TABLE "sale_items" ADD COLUMN "invoiceDiscountShare" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN "rateSetById" TEXT;

ALTER TABLE "sales" ADD COLUMN "belowCostApprovalId" TEXT;

-- Orders keep the resolved price beside the rate, as invoices do (decision Q1).
ALTER TABLE "sales_order_items" ADD COLUMN "listRate" DECIMAL(18,2),
ADD COLUMN "rateSetById" TEXT;
UPDATE "sales_order_items" SET "listRate" = "rate" WHERE "listRate" IS NULL;
ALTER TABLE "sales_order_items" ALTER COLUMN "listRate" SET NOT NULL;

-- An invoice's payment at sale is marked, so it can be reversed with the invoice and so the
-- Walk-in Customer can only ever pay at sale (decisions Q6, Q9).
ALTER TABLE "sales_payments" ADD COLUMN "atSaleId" TEXT;
CREATE UNIQUE INDEX "sales_payments_atSaleId_key" ON "sales_payments"("atSaleId");
ALTER TABLE "sales_payments" ADD CONSTRAINT "sales_payments_atSaleId_fkey" FOREIGN KEY ("atSaleId") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ============================ CHECK CONSTRAINTS ============================================
-- A line's net value: lineTotal = qty x rate - item discount; its share of the invoice discount
-- cannot take it below zero.
ALTER TABLE "sale_items" ADD CONSTRAINT "si_line_total" CHECK ("lineTotal" = ROUND("qty" * "rate", 2) - "discount");
ALTER TABLE "sale_items" ADD CONSTRAINT "si_share_nonneg" CHECK ("invoiceDiscountShare" >= 0 AND "invoiceDiscountShare" <= "lineTotal" AND "listRate" >= 0 AND "vatAmount" >= 0);
-- Q1: a rate that differs from the resolved price names the user who set it.
ALTER TABLE "sale_items" ADD CONSTRAINT "si_rate_set_by" CHECK ("rate" = "listRate" OR "rateSetById" IS NOT NULL);
ALTER TABLE "sales_order_items" ADD CONSTRAINT "soi_rate_set_by" CHECK ("rate" = "listRate" OR "rateSetById" IS NOT NULL);
ALTER TABLE "sales_order_items" ADD CONSTRAINT "soi_amounts_nonneg" CHECK ("listRate" >= 0 AND "discount" >= 0 AND "discount" <= ROUND("qty" * "rate", 2));
-- Q5: hard backstop for round-off; the configured limit (default 1.00) is checked by the service.
ALTER TABLE "sales" ADD CONSTRAINT "s_round_off_backstop" CHECK (ABS("roundOff") <= 10);
ALTER TABLE "sales" ADD CONSTRAINT "s_amounts_nonneg" CHECK ("subtotal" >= 0 AND "vatAmount" >= 0 AND "costTotal" >= 0);
-- A credit override names an approver who is neither the creator nor the poster.
ALTER TABLE "sales" ADD CONSTRAINT "s_credit_override_independent" CHECK (
  NOT "creditOverride" OR ("creditApprovedById" IS NOT NULL AND "creditApprovedById" <> "createdById"
                           AND "postedById" IS NOT NULL AND "creditApprovedById" <> "postedById"));
-- Q4: every return names its invoice and invoice line.
ALTER TABLE "sales_returns" ADD CONSTRAINT "sr_needs_invoice" CHECK ("saleId" IS NOT NULL AND "total" >= 0);
ALTER TABLE "sales_return_items" ADD CONSTRAINT "sri_needs_invoice_line" CHECK ("saleItemId" IS NOT NULL);
ALTER TABLE "stock_count_items" ADD CONSTRAINT "sci_nonneg" CHECK ("systemQty" >= 0 AND "countedQty" >= 0);

-- Q6: the Walk-in Customer is cash-only (credit limit 0) and always active. Added NOT VALID, then
-- validated; an older database whose walk-in row breaks it gets a notice and keeps the rule for changes.
ALTER TABLE "customers" ADD CONSTRAINT "cust_walkin_cash_only" CHECK (NOT "isWalkIn" OR ("creditLimit" = 0 AND "status" = 'ACTIVE')) NOT VALID;
DO $$
BEGIN
  BEGIN
    ALTER TABLE "customers" VALIDATE CONSTRAINT "cust_walkin_cash_only";
  EXCEPTION WHEN check_violation THEN
    RAISE NOTICE 'the Walk-in Customer has a credit limit or is inactive: set its credit limit to 0 and status to ACTIVE';
  END;
END $$;

-- ============================ CUSTOMERS =====================================================
-- Q6: the walk-in flag can be neither switched on nor off after creation, and the Walk-in Customer
-- cannot be deleted.
CREATE OR REPLACE FUNCTION dms_guard_walkin_customer() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."isWalkIn" THEN
      RAISE EXCEPTION 'DMS_WALKIN: the Walk-in Customer cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW."isWalkIn" IS DISTINCT FROM OLD."isWalkIn" THEN
    RAISE EXCEPTION 'DMS_WALKIN: a customer cannot be made, or stop being, the Walk-in Customer' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "customers_walkin_guard" BEFORE UPDATE OR DELETE ON "customers"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_walkin_customer();

-- ============================ DOCUMENT LINES ================================================
-- Lines of sales and sales returns change only while their document is a draft.
-- TG_ARGV[0] = parent table, TG_ARGV[1] = the line's column holding the parent id.
CREATE OR REPLACE FUNCTION dms_guard_draft_child() RETURNS trigger AS $$
DECLARE
  parent_status TEXT;
  parent_id TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    parent_id := to_jsonb(OLD) ->> TG_ARGV[1];
    EXECUTE format('SELECT "status"::text FROM %I WHERE "id" = $1', TG_ARGV[0]) INTO parent_status USING parent_id;
    -- parent already gone: the line is being removed with its deleted draft (ON DELETE CASCADE)
    IF parent_status IS NOT NULL AND parent_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: lines of a posted % cannot be changed or deleted', TG_ARGV[0];
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    parent_id := to_jsonb(NEW) ->> TG_ARGV[1];
    EXECUTE format('SELECT "status"::text FROM %I WHERE "id" = $1', TG_ARGV[0]) INTO parent_status USING parent_id;
    IF parent_status IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'DMS_IMMUTABLE: lines can be added or changed only on a draft %', TG_ARGV[0];
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sale_items_draft_only" BEFORE INSERT OR UPDATE OR DELETE ON "sale_items"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_draft_child('sales', 'saleId');
CREATE TRIGGER "sales_return_items_draft_only" BEFORE INSERT OR UPDATE OR DELETE ON "sales_return_items"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_draft_child('sales_returns', 'returnId');

-- ============================ SALES (INVOICES) ==============================================
-- Created only as drafts. A posted invoice may change only POSTED -> REVERSED, its delivery status
-- (who and when) and its derived payment status; a reversed one only its payment status.
-- Posted and reversed invoices are never deleted.
CREATE OR REPLACE FUNCTION dms_guard_sale() RETURNS trigger AS $$
DECLARE
  movable TEXT[] := ARRAY['status', 'deliveryStatus', 'deliveredAt', 'deliveredById', 'paymentStatus', 'updatedAt'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'DMS_SALE_INVALID: an invoice is created as a draft and posted afterwards' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" = 'DRAFT' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: posted invoices cannot be deleted; reverse them instead';
  END IF;
  IF (to_jsonb(NEW) - movable) IS DISTINCT FROM (to_jsonb(OLD) - movable) THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: posted invoices cannot be modified; reverse them or post a return';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (OLD."status" = 'POSTED' AND NEW."status" = 'REVERSED') THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a posted invoice can only be reversed';
  END IF;
  IF OLD."status" <> 'POSTED' AND (NEW."deliveryStatus" IS DISTINCT FROM OLD."deliveryStatus"
      OR NEW."deliveredAt" IS DISTINCT FROM OLD."deliveredAt" OR NEW."deliveredById" IS DISTINCT FROM OLD."deliveredById") THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: the delivery status of a reversed invoice cannot change';
  END IF;
  IF NEW."status" = 'REVERSED' AND OLD."status" = 'POSTED' THEN
    IF EXISTS (SELECT 1 FROM "sales_returns" r WHERE r."saleId" = NEW."id" AND r."status" = 'POSTED') THEN
      RAISE EXCEPTION 'DMS_SALE_INVALID: an invoice with posted returns cannot be reversed' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "sales_payment_allocations" a JOIN "sales_payments" p ON p."id" = a."paymentId"
               WHERE a."saleId" = NEW."id" AND p."status" = 'POSTED' AND p."atSaleId" IS DISTINCT FROM NEW."id") THEN
      RAISE EXCEPTION 'DMS_SALE_INVALID: an invoice settled by a later collection cannot be reversed' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sales_guard" BEFORE INSERT OR UPDATE OR DELETE ON "sales"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_sale();

-- Checks made when a draft invoice is posted (decisions Q1, Q6, Q8, Q9).
CREATE OR REPLACE FUNCTION dms_check_sale_posting() RETURNS trigger AS $$
DECLARE
  walk_in BOOLEAN;
  n_lines INT;
  sum_lines NUMERIC;
  sum_shares NUMERIC;
  sum_vat NUMERIC;
BEGIN
  IF NEW."postedById" IS NULL OR NEW."postedAt" IS NULL THEN
    RAISE EXCEPTION 'DMS_SALE_INVALID: a posted invoice needs its poster' USING ERRCODE = 'check_violation';
  END IF;

  SELECT COUNT(*), COALESCE(SUM("lineTotal"), 0), COALESCE(SUM("invoiceDiscountShare"), 0), COALESCE(SUM("vatAmount"), 0)
    INTO n_lines, sum_lines, sum_shares, sum_vat FROM "sale_items" WHERE "saleId" = NEW."id";
  IF n_lines = 0 THEN
    RAISE EXCEPTION 'DMS_SALE_INVALID: an invoice needs at least one line' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."subtotal" <> sum_lines OR NEW."invoiceDiscount" <> sum_shares OR NEW."vatAmount" <> sum_vat
     OR NEW."grandTotal" <> NEW."subtotal" - NEW."invoiceDiscount" + NEW."vatAmount" + NEW."deliveryCharge" + NEW."roundOff" THEN
    RAISE EXCEPTION 'DMS_SALE_INVALID: invoice totals do not match its lines' USING ERRCODE = 'check_violation';
  END IF;

  -- Q6 / Q9: the Walk-in Customer pays in full at posting and never gets credit.
  SELECT "isWalkIn" INTO walk_in FROM "customers" WHERE "id" = NEW."customerId";
  IF walk_in AND (NEW."paidAtSale" <> NEW."grandTotal" OR NEW."creditOverride") THEN
    RAISE EXCEPTION 'DMS_WALKIN: a Walk-in Customer invoice must be paid in full at posting, without credit' USING ERRCODE = 'check_violation';
  END IF;

  -- Q1 / Q8: a line whose net price (after item discount and its share of the invoice discount) is
  -- below its cost needs an approved PRICE_BELOW_COST request for this invoice, decided by someone
  -- other than the requester, the creator and the poster.
  IF EXISTS (SELECT 1 FROM "sale_items" i WHERE i."saleId" = NEW."id"
             AND i."lineTotal" - i."invoiceDiscountShare" < i."qty" * i."unitCost") THEN
    IF NOT EXISTS (
      SELECT 1 FROM "approval_requests" a
      WHERE a."id" = NEW."belowCostApprovalId" AND a."type" = 'PRICE_BELOW_COST' AND a."entity" = 'Sale'
        AND a."entityId" = NEW."id" AND a."status" = 'APPROVED' AND a."decidedById" IS NOT NULL
        AND a."decidedById" <> a."requestedById" AND a."decidedById" <> NEW."createdById" AND a."decidedById" <> NEW."postedById") THEN
      RAISE EXCEPTION 'DMS_BELOW_COST: a line is priced below cost and has no independent approval' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- A credit override rests on an approved request for this invoice, decided by the named approver.
  IF NEW."creditOverride" AND NOT EXISTS (
      SELECT 1 FROM "approval_requests" a
      WHERE a."type" = 'CREDIT_LIMIT_OVERRIDE' AND a."entity" = 'Sale' AND a."entityId" = NEW."id"
        AND a."status" = 'APPROVED' AND a."decidedById" = NEW."creditApprovedById") THEN
    RAISE EXCEPTION 'DMS_CREDIT_OVERRIDE: the credit override has no approved request' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sales_check_posting" BEFORE UPDATE ON "sales"
  FOR EACH ROW WHEN (OLD."status" = 'DRAFT' AND NEW."status" = 'POSTED')
  EXECUTE FUNCTION dms_check_sale_posting();

-- ============================ PAYMENTS AND ALLOCATIONS ======================================
-- A collection is never deleted; it may only change POSTED -> REVERSED.
CREATE OR REPLACE FUNCTION dms_guard_sales_payment() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: collections cannot be deleted; reverse them instead';
  END IF;
  IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status')
     OR NOT (OLD."status" = 'POSTED' AND NEW."status" = 'REVERSED') THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a collection can only be reversed';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sales_payments_guard" BEFORE UPDATE OR DELETE ON "sales_payments"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_sales_payment();

-- Checked at commit, when the payment's allocations are in place:
--  * the Walk-in Customer pays only at sale (Q9);
--  * a payment at sale belongs to its invoice's customer, equals the invoice's paid-at-sale amount and
--    is allocated in full to that invoice;
--  * a payment at sale is reversed only together with its invoice.
CREATE OR REPLACE FUNCTION dms_check_sales_payment() RETURNS trigger AS $$
DECLARE
  p RECORD;
  s RECORD;
  walk_in BOOLEAN;
  allocated NUMERIC;
  elsewhere INT;
BEGIN
  SELECT * INTO p FROM "sales_payments" WHERE "id" = NEW."id";
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT "isWalkIn" INTO walk_in FROM "customers" WHERE "id" = p."customerId";
  IF walk_in AND p."atSaleId" IS NULL THEN
    RAISE EXCEPTION 'DMS_WALKIN: the Walk-in Customer pays only at sale; collections cannot be recorded for it' USING ERRCODE = 'check_violation';
  END IF;
  IF p."atSaleId" IS NOT NULL THEN
    SELECT * INTO s FROM "sales" WHERE "id" = p."atSaleId";
    SELECT COALESCE(SUM("amount"), 0), COUNT(*) FILTER (WHERE "saleId" <> p."atSaleId")
      INTO allocated, elsewhere FROM "sales_payment_allocations" WHERE "paymentId" = p."id";
    IF s."customerId" <> p."customerId" OR s."paidAtSale" <> p."amount" OR allocated <> p."amount" OR elsewhere > 0 THEN
      RAISE EXCEPTION 'DMS_SALE_INVALID: a payment at sale must equal the amount paid on its invoice and be allocated to it in full' USING ERRCODE = 'check_violation';
    END IF;
    IF p."status" = 'POSTED' AND s."status" <> 'POSTED' THEN
      RAISE EXCEPTION 'DMS_SALE_INVALID: a payment at sale needs its posted invoice' USING ERRCODE = 'check_violation';
    END IF;
    IF p."status" = 'REVERSED' AND s."status" <> 'REVERSED' THEN
      RAISE EXCEPTION 'DMS_SALE_INVALID: a payment at sale is reversed only with its invoice' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "sales_payments_check"
  AFTER INSERT OR UPDATE ON "sales_payments"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_sales_payment();

-- Allocations are history: never changed or deleted (a reversed collection keeps them; dues ignore them).
CREATE TRIGGER "sales_payment_allocations_immutable" BEFORE UPDATE OR DELETE ON "sales_payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION dms_raise_immutable();

-- A new allocation joins a posted collection to a posted invoice of the same customer and never takes
-- the invoice above its grand total or the collection above its amount. The invoice row is locked so
-- concurrent allocations are checked one after the other.
CREATE OR REPLACE FUNCTION dms_check_sales_allocation() RETURNS trigger AS $$
DECLARE
  s RECORD;
  p RECORD;
  on_sale NUMERIC;
  on_payment NUMERIC;
BEGIN
  SELECT * INTO s FROM "sales" WHERE "id" = NEW."saleId" FOR UPDATE;
  SELECT * INTO p FROM "sales_payments" WHERE "id" = NEW."paymentId";
  IF s."status" <> 'POSTED' OR p."status" <> 'POSTED' OR s."customerId" <> p."customerId" THEN
    RAISE EXCEPTION 'DMS_ALLOCATION_INVALID: a collection settles only posted invoices of the same customer' USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(SUM(a."amount"), 0) INTO on_sale FROM "sales_payment_allocations" a
    JOIN "sales_payments" x ON x."id" = a."paymentId" WHERE a."saleId" = NEW."saleId" AND x."status" = 'POSTED';
  SELECT COALESCE(SUM("amount"), 0) INTO on_payment FROM "sales_payment_allocations" WHERE "paymentId" = NEW."paymentId";
  IF on_sale > s."grandTotal" OR on_payment > p."amount" THEN
    RAISE EXCEPTION 'DMS_ALLOCATION_INVALID: allocation exceeds the invoice total or the collection amount' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sales_payment_allocations_check" AFTER INSERT ON "sales_payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION dms_check_sales_allocation();

-- ============================ SALES RETURNS =================================================
-- Created as drafts; once posted, never changed or deleted (decision Q4: corrections by a new document).
CREATE OR REPLACE FUNCTION dms_guard_sales_return() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'DMS_RETURN_INVALID: a return is created as a draft and posted afterwards' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: posted sales returns cannot be changed or deleted';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sales_returns_guard" BEFORE INSERT OR UPDATE OR DELETE ON "sales_returns"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_sales_return();

-- Q4 / Q9 checks when a return is posted. The invoice row is locked so two returns of the same
-- invoice are checked one after the other.
CREATE OR REPLACE FUNCTION dms_check_sales_return_posting() RETURNS trigger AS $$
DECLARE
  s RECORD;
  walk_in BOOLEAN;
  bad INT;
  items_total NUMERIC;
BEGIN
  SELECT * INTO s FROM "sales" WHERE "id" = NEW."saleId" FOR UPDATE;
  IF NOT FOUND OR s."status" <> 'POSTED' OR s."customerId" <> NEW."customerId" THEN
    RAISE EXCEPTION 'DMS_RETURN_INVALID: a return needs a posted invoice of the same customer' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "isWalkIn" INTO walk_in FROM "customers" WHERE "id" = NEW."customerId";
  IF walk_in AND NEW."refundAccountId" IS NULL THEN
    RAISE EXCEPTION 'DMS_WALKIN: a Walk-in Customer return must be refunded through a money account' USING ERRCODE = 'check_violation';
  END IF;
  SELECT COUNT(*), COALESCE(SUM("lineTotal"), 0) INTO bad, items_total FROM "sales_return_items" WHERE "returnId" = NEW."id";
  IF bad = 0 OR items_total <> NEW."total" THEN
    RAISE EXCEPTION 'DMS_RETURN_INVALID: a return needs lines that add up to its total' USING ERRCODE = 'check_violation';
  END IF;
  -- every line: on this invoice, same product, original cost; over all posted returns of the line
  -- (this one included) quantity <= sold and credit <= the line's net value
  SELECT COUNT(*) INTO bad
  FROM "sales_return_items" ri
  LEFT JOIN "sale_items" si ON si."id" = ri."saleItemId"
  WHERE ri."returnId" = NEW."id"
    AND (si."id" IS NULL OR si."saleId" <> NEW."saleId" OR si."productId" <> ri."productId" OR si."unitCost" <> ri."unitCost"
         OR (SELECT SUM(x."qty") FROM "sales_return_items" x JOIN "sales_returns" r ON r."id" = x."returnId"
             WHERE x."saleItemId" = si."id" AND (r."status" = 'POSTED' OR r."id" = NEW."id")) > si."qty"
         OR (SELECT SUM(x."lineTotal") FROM "sales_return_items" x JOIN "sales_returns" r ON r."id" = x."returnId"
             WHERE x."saleItemId" = si."id" AND (r."status" = 'POSTED' OR r."id" = NEW."id")) > si."lineTotal" - si."invoiceDiscountShare");
  IF bad > 0 THEN
    RAISE EXCEPTION 'DMS_RETURN_EXCEEDS: a returned line is not on the invoice, or exceeds the quantity or value still returnable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sales_returns_check_posting" BEFORE UPDATE ON "sales_returns"
  FOR EACH ROW WHEN (OLD."status" = 'DRAFT' AND NEW."status" = 'POSTED')
  EXECUTE FUNCTION dms_check_sales_return_posting();

-- ============================ CODES =========================================================
-- Automatic codes for the minimal SR/DSR list (decision Q2): sales representatives and the basic
-- staff record each SR/DSR is linked to.
CREATE SEQUENCE IF NOT EXISTS "rep_code_seq" START 1;
CREATE SEQUENCE IF NOT EXISTS "employee_code_seq" START 1;
