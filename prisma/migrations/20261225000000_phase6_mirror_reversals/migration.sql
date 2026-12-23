-- =============================================================================
-- Phase 6 Step 2a (OD-50 (a); docs/PHASE6_PLAN.md §14, §15): a reversal is the exact opposite of its original.
-- For every reversal entry, of every phase, checked at COMMIT: the same lines as the original (account, customer,
-- supplier, SR/DSR, employee, amount) with debit and credit exchanged; no line more and none less.
-- The application has always written reversals this way (src/server/posting/journal.ts, reverseJournal).
-- As in OD-43 (a): existing data is looked at first; if it breaks the rule, the migration stops and changes nothing.
-- Forward-only; no row is changed; no existing migration is edited.
-- =============================================================================

-- True when the lines of the two entries are exact opposites. The memo is text for the reader and is not compared.
CREATE FUNCTION dms_is_mirror(p_reversal TEXT, p_original TEXT) RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT NOT EXISTS (
      SELECT "accountId", "customerId", "supplierId", "salesRepId", "employeeId", "debit", "credit" FROM "journal_entry_lines" WHERE "journalEntryId" = p_reversal
      EXCEPT ALL
      SELECT "accountId", "customerId", "supplierId", "salesRepId", "employeeId", "credit", "debit" FROM "journal_entry_lines" WHERE "journalEntryId" = p_original)
    AND NOT EXISTS (
      SELECT "accountId", "customerId", "supplierId", "salesRepId", "employeeId", "credit", "debit" FROM "journal_entry_lines" WHERE "journalEntryId" = p_original
      EXCEPT ALL
      SELECT "accountId", "customerId", "supplierId", "salesRepId", "employeeId", "debit", "credit" FROM "journal_entry_lines" WHERE "journalEntryId" = p_reversal)
$$;

DO $$
DECLARE v_list TEXT; v_count INT;
BEGIN
  SELECT COUNT(*), string_agg(x.no || ': not the exact opposite of ' || x.orig, E'\n') FILTER (WHERE x.rn <= 50) INTO v_count, v_list
    FROM (SELECT r."entryNo" no, o."entryNo" orig, row_number() OVER (ORDER BY r."entryNo") rn
            FROM "journal_entries" r JOIN "journal_entries" o ON o."id" = r."reversalOfId" WHERE NOT dms_is_mirror(r."id", o."id")) x;
  IF v_count > 0 THEN
    RAISE EXCEPTION E'DMS_REVERSAL_NOT_MIRROR: % reversal(s) in this database are not the opposite of their original entry. Nothing was changed. Do not repair them by hand; show this list to the owner:\n%', v_count, v_list;
  END IF;
END $$;

CREATE FUNCTION dms_check_reversal_mirror() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT dms_is_mirror(NEW."id", NEW."reversalOfId") THEN
    RAISE EXCEPTION 'DMS_REVERSAL_NOT_MIRROR: reversal % is not the exact opposite of the entry it reverses (same accounts, parties and amounts, sides exchanged)', NEW."entryNo"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "jes_reversal_mirror" AFTER INSERT ON "journal_entries" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."reversalOfId" IS NOT NULL) EXECUTE FUNCTION dms_check_reversal_mirror();
