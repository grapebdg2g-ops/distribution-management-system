-- =============================================================================
-- Inventory control account: the Inventory GL can only move together with the stock ledger.
-- Checked at COMMIT for every journal entry that has Inventory lines or linked stock movements:
--   Σ(debit − credit) on the Inventory account  =  Σ stock_movements.totalCost linked to the entry.
-- A manual journal (or any direct SQL) that debits or credits Inventory without moving stock is
-- refused, so "Inventory GL = stock ledger" holds by construction, not only by later checking.
-- =============================================================================
CREATE OR REPLACE FUNCTION dms_assert_inventory_matches_stock() RETURNS trigger AS $$
DECLARE v_entry TEXT; v_inv TEXT; v_gl NUMERIC; v_stock NUMERIC;
BEGIN
  v_entry := NEW."journalEntryId";
  IF v_entry IS NULL THEN RETURN NULL; END IF;
  SELECT "id" INTO v_inv FROM "chart_of_accounts" WHERE "systemKey" = 'INVENTORY';
  IF v_inv IS NULL THEN RETURN NULL; END IF;
  -- Separate IFs: PL/pgSQL does not short-circuit AND, and stock_movements rows have no accountId.
  IF TG_TABLE_NAME = 'journal_entry_lines' THEN
    IF NEW."accountId" <> v_inv THEN RETURN NULL; END IF;
  END IF;
  SELECT COALESCE(SUM("debit" - "credit"), 0) INTO v_gl FROM "journal_entry_lines" WHERE "journalEntryId" = v_entry AND "accountId" = v_inv;
  SELECT COALESCE(SUM("totalCost"), 0) INTO v_stock FROM "stock_movements" WHERE "journalEntryId" = v_entry;
  IF v_gl <> v_stock THEN
    RAISE EXCEPTION 'DMS_INVENTORY_WITHOUT_STOCK: journal entry % moves Inventory by % but its stock movements total %', v_entry, v_gl, v_stock
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "jel_inventory_matches_stock"
  AFTER INSERT ON "journal_entry_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_assert_inventory_matches_stock();

CREATE CONSTRAINT TRIGGER "sm_inventory_matches_gl"
  AFTER INSERT ON "stock_movements"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_assert_inventory_matches_stock();
