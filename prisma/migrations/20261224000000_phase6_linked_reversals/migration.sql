-- =============================================================================
-- Phase 6 Step 2 (H2, OD-43; docs/PHASE6_PLAN.md §4): no unlinked reversals.
--   * A reversal entry of a Phase 2 – 4 document is accepted at COMMIT only when its own document is reversed too.
--   * The other way round, an entry or a document cannot be marked reversed without the reversal entry. Without
--     this half the two could still be made apart, one after the other.
--   * Phase 5 documents keep their own checks (jes_sr_reversal_linked, jes_commission_not_reversed, jes_salary_document).
-- OD-43 (a): existing data is looked at first; if it breaks the rule, the migration stops and changes nothing.
-- Forward-only; no row is changed; no existing migration is edited.
-- =============================================================================

-- What is wrong with this entry as a reversal; NULL when nothing is. The document's type comes from the original entry.
CREATE FUNCTION dms_reversal_problem(p_entry TEXT) RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE r RECORD; o RECORD; v_src TEXT; v_ok BOOLEAN;
BEGIN
  SELECT * INTO r FROM "journal_entries" WHERE "id" = p_entry;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF (r."source" = 'REVERSAL') <> (r."reversalOfId" IS NOT NULL) THEN
    RETURN 'only an entry of type REVERSAL reverses another entry, and it names that entry';
  END IF;
  IF r."reversalOfId" IS NULL THEN RETURN NULL; END IF;

  SELECT * INTO o FROM "journal_entries" WHERE "id" = r."reversalOfId";
  v_src := o."source"::text;
  IF o."status" <> 'REVERSED' THEN RETURN 'the original entry ' || o."entryNo" || ' is not marked reversed'; END IF;
  IF r."date" < o."date" THEN RETURN 'it is dated before the original entry ' || o."entryNo"; END IF;

  -- Phase 5 documents: their own checks.
  IF v_src IN ('SR_COLLECTION', 'SR_DEPOSIT', 'SR_WRITE_OFF', 'COMMISSION', 'COMMISSION_OFFSET', 'COMMISSION_PAYMENT', 'SALARY', 'SALARY_PAYMENT') THEN
    RETURN NULL;
  END IF;

  v_ok := CASE v_src
    WHEN 'PURCHASE' THEN EXISTS (SELECT 1 FROM "purchases" WHERE "journalEntryId" = o."id" AND "status" = 'REVERSED')
    WHEN 'SUPPLIER_PAYMENT' THEN EXISTS (SELECT 1 FROM "purchase_payments" WHERE "journalEntryId" = o."id" AND "status" = 'REVERSED')
    WHEN 'SALE' THEN EXISTS (SELECT 1 FROM "sales" WHERE "journalEntryId" = o."id" AND "status" = 'REVERSED')
    WHEN 'CUSTOMER_COLLECTION' THEN EXISTS (SELECT 1 FROM "sales_payments" WHERE "journalEntryId" = o."id" AND "status" = 'REVERSED')
    WHEN 'VOUCHER' THEN EXISTS (SELECT 1 FROM "transactions" WHERE "journalEntryId" = o."id" AND "reversalEntryId" = r."id" AND "status" = 'REVERSED')
    WHEN 'EXPENSE' THEN EXISTS (SELECT 1 FROM "expenses" WHERE "journalEntryId" = o."id" AND "reversalEntryId" = r."id" AND "status" = 'REVERSED')
    WHEN 'INCOME' THEN EXISTS (SELECT 1 FROM "incomes" WHERE "journalEntryId" = o."id" AND "reversalEntryId" = r."id" AND "status" = 'REVERSED')
    WHEN 'OPENING_BALANCE' THEN true
    ELSE false -- returns, stock adjustments, the year-end close and reversals are never reversed
  END;
  IF NOT v_ok THEN
    RETURN 'the document of ' || o."entryNo" || ' (' || lower(replace(v_src, '_', ' ')) || ') is not reversed by it';
  END IF;

  -- An opening entry is its own document. Opening stock is corrected by a stock adjustment only (D12), and the
  -- opening figure shown on a customer or supplier must not outlive its entry.
  IF v_src = 'OPENING_BALANCE' THEN
    IF EXISTS (SELECT 1 FROM "stock_movements" WHERE "journalEntryId" = o."id") THEN
      RETURN 'opening stock (' || o."entryNo" || ') is corrected by a stock adjustment, never reversed';
    END IF;
    IF EXISTS (SELECT 1 FROM "journal_entry_lines" l
                 LEFT JOIN "customers" c ON c."id" = l."customerId" LEFT JOIN "suppliers" s ON s."id" = l."supplierId"
                WHERE l."journalEntryId" = o."id" AND (c."openingBalanceDate" IS NOT NULL OR s."openingBalanceDate" IS NOT NULL)
                  AND NOT EXISTS (SELECT 1 FROM "journal_entry_lines" l2 JOIN "journal_entries" e2 ON e2."id" = l2."journalEntryId"
                                   WHERE e2."source" = 'OPENING_BALANCE' AND e2."status" = 'POSTED'
                                     AND (l2."customerId" = l."customerId" OR l2."supplierId" = l."supplierId"))) THEN
      RETURN 'the opening balance of a customer or supplier of ' || o."entryNo" || ' is still shown as posted';
    END IF;
  END IF;
  RETURN NULL;
END $$;

-- Every place in the books where the rule is broken (this migration and db:verify).
CREATE FUNCTION dms_unlinked_reversals() RETURNS TABLE(problem TEXT) LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT x.no || ': ' || x.p FROM (
    SELECT e."entryNo" no, dms_reversal_problem(e."id") p FROM "journal_entries" e WHERE e."source" = 'REVERSAL' OR e."reversalOfId" IS NOT NULL) x
   WHERE x.p IS NOT NULL
  UNION ALL
  SELECT e."entryNo" || ': marked reversed, but no entry reverses it' FROM "journal_entries" e
   WHERE e."status" = 'REVERSED' AND NOT EXISTS (SELECT 1 FROM "journal_entries" r WHERE r."reversalOfId" = e."id")
  UNION ALL
  SELECT d.no || ': marked reversed, but its entry ' || e."entryNo" || ' is not' FROM (
      SELECT "purchaseNo" no, "journalEntryId" je FROM "purchases" WHERE "status" = 'REVERSED'
      UNION ALL SELECT "paymentNo", "journalEntryId" FROM "purchase_payments" WHERE "status" = 'REVERSED'
      UNION ALL SELECT "invoiceNo", "journalEntryId" FROM "sales" WHERE "status" = 'REVERSED'
      UNION ALL SELECT "receiptNo", "journalEntryId" FROM "sales_payments" WHERE "status" = 'REVERSED') d
    JOIN "journal_entries" e ON e."id" = d.je WHERE e."status" <> 'REVERSED'
$$;

DO $$
DECLARE v_list TEXT; v_count INT;
BEGIN
  SELECT COUNT(*), string_agg(problem, E'\n') FILTER (WHERE rn <= 50) INTO v_count, v_list
    FROM (SELECT problem, row_number() OVER (ORDER BY problem) rn FROM dms_unlinked_reversals()) x;
  IF v_count > 0 THEN
    RAISE EXCEPTION E'DMS_UNLINKED_REVERSAL: % reversal(s) in this database do not agree with their document. Nothing was changed. Do not repair them by hand; show this list to the owner:\n%', v_count, v_list;
  END IF;
END $$;

CREATE FUNCTION dms_check_reversal_linked() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_problem TEXT;
BEGIN
  v_problem := dms_reversal_problem(NEW."id");
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: %', v_problem USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION dms_check_reversed_has_reversal() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "journal_entries" WHERE "reversalOfId" = NEW."id") THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: entry % is marked reversed only together with the entry that reverses it', NEW."entryNo" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION dms_check_reversed_document_entry() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."journalEntryId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "journal_entries" WHERE "id" = NEW."journalEntryId" AND "status" = 'REVERSED') THEN
    RAISE EXCEPTION 'DMS_REVERSAL_INVALID: a document (%) is marked reversed only together with its journal entry', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "jes_reversal_linked" AFTER INSERT ON "journal_entries" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."source" = 'REVERSAL' OR NEW."reversalOfId" IS NOT NULL) EXECUTE FUNCTION dms_check_reversal_linked();
CREATE CONSTRAINT TRIGGER "jes_reversed_has_reversal" AFTER INSERT OR UPDATE ON "journal_entries" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."status" = 'REVERSED') EXECUTE FUNCTION dms_check_reversed_has_reversal();
CREATE CONSTRAINT TRIGGER "purchases_reversed_entry" AFTER UPDATE ON "purchases" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."status" = 'REVERSED') EXECUTE FUNCTION dms_check_reversed_document_entry();
CREATE CONSTRAINT TRIGGER "purchase_payments_reversed_entry" AFTER UPDATE ON "purchase_payments" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."status" = 'REVERSED') EXECUTE FUNCTION dms_check_reversed_document_entry();
CREATE CONSTRAINT TRIGGER "sales_reversed_entry" AFTER UPDATE ON "sales" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."status" = 'REVERSED') EXECUTE FUNCTION dms_check_reversed_document_entry();
CREATE CONSTRAINT TRIGGER "sales_payments_reversed_entry" AFTER INSERT OR UPDATE ON "sales_payments" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."status" = 'REVERSED') EXECUTE FUNCTION dms_check_reversed_document_entry();
