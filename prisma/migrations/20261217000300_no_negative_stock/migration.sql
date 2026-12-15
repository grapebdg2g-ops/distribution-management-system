-- Owner's decision (15-12-2026): negative stock is impossible everywhere, for every user and document.
-- The stock engine refuses it; these constraints refuse it even for direct SQL.
-- Added NOT VALID first, so new and updated rows are always checked; then validated against existing
-- rows. If an older database already holds a negative row (only possible before this decision), the
-- constraint stays enforced for new rows and a notice asks for the stock to be corrected.
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_qty_not_negative" CHECK ("qtyOnHand" >= 0) NOT VALID;
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_qty_after_not_negative" CHECK ("qtyAfter" >= 0) NOT VALID;

DO $$
BEGIN
  BEGIN
    ALTER TABLE "inventory" VALIDATE CONSTRAINT "inventory_qty_not_negative";
  EXCEPTION WHEN check_violation THEN
    RAISE NOTICE 'inventory holds negative quantities from before 15-12-2026: correct them with stock adjustments';
  END;
  BEGIN
    ALTER TABLE "stock_movements" VALIDATE CONSTRAINT "stock_movements_qty_after_not_negative";
  EXCEPTION WHEN check_violation THEN
    RAISE NOTICE 'stock_movements holds negative running quantities from before 15-12-2026 (history is kept as posted)';
  END;
END $$;
