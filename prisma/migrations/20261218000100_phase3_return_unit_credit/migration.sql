-- Phase 3: tighten the sales-return backstop (decision Q4).
-- The first version capped the credit of all returns of an invoice line at the line's net value.
-- A partial return could therefore be credited above the net price per unit. Now the credit of all
-- posted returns of a line (this one included) may not exceed the line's net value for the quantity
-- returned so far: ROUND(net × returned qty / sold qty, 2). This is exactly what the service computes
-- (the last units take the remainder), so valid returns are unaffected.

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
             WHERE x."saleItemId" = si."id" AND (r."status" = 'POSTED' OR r."id" = NEW."id"))
            > ROUND((si."lineTotal" - si."invoiceDiscountShare")
                    * (SELECT SUM(x."qty") FROM "sales_return_items" x JOIN "sales_returns" r ON r."id" = x."returnId"
                       WHERE x."saleItemId" = si."id" AND (r."status" = 'POSTED' OR r."id" = NEW."id"))
                    / si."qty", 2));
  IF bad > 0 THEN
    RAISE EXCEPTION 'DMS_RETURN_EXCEEDS: a returned line is not on the invoice, or exceeds the quantity or value still returnable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
