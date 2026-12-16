-- Phase 3: sales-return refund rule (owner's decision, 16-12-2026). Walk-in rule Q9 is kept.
--  1. A return first reduces what is still outstanding on its invoice (credit to the customer's account).
--  2. Only the credit left after that may be refunded through a money account.
--  3. The refund never exceeds what was collected against the invoice and not yet refunded.
--  4. An unpaid or partly paid invoice whose return fits in the outstanding amount gets no money refund.
-- A return's credit is therefore split, and both parts are stored:
--   refundAmount   = money paid back through refundAccountId;
--   roundOffAmount = credit beyond what the invoice charged (only after a negative round-off): it reverses
--                    that round-off instead of being paid or credited;
--   the rest (total - refundAmount - roundOffAmount) is credited to the customer's account.

ALTER TABLE "sales_returns" ADD COLUMN "refundAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN "roundOffAmount" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- Returns posted before this rule were either refunded in full or credited in full. Posted returns are
-- otherwise frozen, so their guard is paused for this one backfill.
ALTER TABLE "sales_returns" DISABLE TRIGGER "sales_returns_guard";
UPDATE "sales_returns" SET "refundAmount" = "total" WHERE "status" = 'POSTED' AND "refundAccountId" IS NOT NULL;
ALTER TABLE "sales_returns" ENABLE TRIGGER "sales_returns_guard";

ALTER TABLE "sales_returns" ADD CONSTRAINT "sr_settlement_parts" CHECK (
  "refundAmount" >= 0 AND "roundOffAmount" >= 0 AND "refundAmount" + "roundOffAmount" <= "total"
  AND ("refundAccountId" IS NOT NULL OR "refundAmount" = 0));

-- Posting checks: replaces the function as defined in 20261218000100 (that migration is not changed).
-- It keeps every earlier check and adds the settlement split, recomputed from posted documents only.
CREATE OR REPLACE FUNCTION dms_check_sales_return_posting() RETURNS trigger AS $$
DECLARE
  s RECORD;
  walk_in BOOLEAN;
  bad INT;
  items_total NUMERIC;
  collected NUMERIC;
  refunded NUMERIC;
  credited NUMERIC;
  outstanding NUMERIC;
  customer_credit NUMERIC;
  exp_round NUMERIC;
  exp_refund NUMERIC;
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
  SELECT COUNT(*) INTO bad
  FROM "sales_return_items" ri
  LEFT JOIN "sale_items" si ON si."id" = ri."saleItemId"
  WHERE ri."returnId" = NEW."id"
    AND (si."id" IS NULL OR si."saleId" <> NEW."saleId" OR si."productId" <> ri."productId" OR si."unitCost" <> ri."unitCost"
         OR (SELECT SUM(x."qty") FROM "sales_return_items" x JOIN "sales_returns" r ON r."id" = x."returnId"
             WHERE x."saleItemId" = si."id" AND (r."status" = 'POSTED' OR r."id" = NEW."id")) > si."qty"
         OR (SELECT SUM(x."lineTotal") FROM "sales_return_items" x JOIN "sales_returns" r ON r."id" = x."returnId"
             WHERE x."saleItemId" = si."id" AND (r."status" = 'POSTED' OR r."id" = NEW."id"))
            > ROUND((si."lineTotal" - si."invoiceDiscountShare")
                    * (SELECT SUM(x."qty") FROM "sales_return_items" x JOIN "sales_returns" r ON r."id" = x."returnId"
                       WHERE x."saleItemId" = si."id" AND (r."status" = 'POSTED' OR r."id" = NEW."id"))
                    / si."qty", 2));
  IF bad > 0 THEN
    RAISE EXCEPTION 'DMS_RETURN_EXCEEDS: a returned line is not on the invoice, or exceeds the quantity or value still returnable' USING ERRCODE = 'check_violation';
  END IF;

  -- Settlement split (see the header of this migration).
  SELECT COALESCE(SUM(a."amount"), 0) INTO collected
    FROM "sales_payment_allocations" a JOIN "sales_payments" p ON p."id" = a."paymentId"
    WHERE a."saleId" = s."id" AND p."status" = 'POSTED';
  SELECT COALESCE(SUM("refundAmount"), 0), COALESCE(SUM("total" - "refundAmount" - "roundOffAmount"), 0) INTO refunded, credited
    FROM "sales_returns" WHERE "saleId" = s."id" AND "status" = 'POSTED' AND "id" <> NEW."id";
  outstanding := GREATEST(s."grandTotal" - collected - credited, 0);
  customer_credit := LEAST(NEW."total", GREATEST(s."grandTotal" - refunded - credited, 0));
  exp_round := NEW."total" - customer_credit;
  exp_refund := CASE WHEN NEW."refundAccountId" IS NULL THEN 0
                     ELSE LEAST(GREATEST(customer_credit - outstanding, 0), GREATEST(collected - refunded, 0)) END;
  IF NEW."roundOffAmount" <> exp_round OR NEW."refundAmount" <> exp_refund THEN
    RAISE EXCEPTION 'DMS_RETURN_INVALID: a return reduces the invoice''s outstanding amount first; only the rest may be refunded, and never more than was collected on the invoice' USING ERRCODE = 'check_violation';
  END IF;
  IF walk_in AND NEW."total" - NEW."refundAmount" - NEW."roundOffAmount" <> 0 THEN
    RAISE EXCEPTION 'DMS_WALKIN: a Walk-in Customer return must be refunded through a money account' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- Collections: everything checked before, plus: a collection that a return's refund relied on cannot be
-- reversed, so refunds on an invoice never exceed what was collected on it.
CREATE OR REPLACE FUNCTION dms_check_sales_payment() RETURNS trigger AS $$
DECLARE
  p RECORD;
  s RECORD;
  walk_in BOOLEAN;
  allocated NUMERIC;
  elsewhere INT;
  short INT;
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
  IF p."status" = 'REVERSED' THEN
    SELECT COUNT(*) INTO short FROM (SELECT DISTINCT "saleId" FROM "sales_payment_allocations" WHERE "paymentId" = p."id") x
    WHERE (SELECT COALESCE(SUM(r."refundAmount"), 0) FROM "sales_returns" r WHERE r."saleId" = x."saleId" AND r."status" = 'POSTED')
        > (SELECT COALESCE(SUM(a."amount"), 0) FROM "sales_payment_allocations" a JOIN "sales_payments" q ON q."id" = a."paymentId"
           WHERE a."saleId" = x."saleId" AND q."status" = 'POSTED');
    IF short > 0 THEN
      RAISE EXCEPTION 'DMS_ALLOCATION_INVALID: a return of this invoice was refunded from this collection, so it cannot be reversed' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
