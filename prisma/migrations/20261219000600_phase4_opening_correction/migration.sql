-- Phase 4 (M6, owner decision D12): opening balances are corrected by reversing the opening entry and
-- importing the right figure again. The informational copy on customers / suppliers
-- ("openingBalance", "openingBalanceDate"), frozen by migration 20261217000400, may now change only to
-- match the ledger: the sum of the party's live (posted, not reversed) OPENING_BALANCE lines on AR / AP
-- and the date of that entry, or zero with no date once every opening entry is reversed.
-- A change that does not match the ledger is still refused, so the copy can never be edited by hand.
CREATE OR REPLACE FUNCTION dms_guard_party_opening_balance() RETURNS trigger AS $$
DECLARE v_amount NUMERIC(18, 2); v_date DATE;
BEGIN
  IF OLD."openingBalanceDate" IS NULL
     OR (NEW."openingBalance" IS NOT DISTINCT FROM OLD."openingBalance" AND NEW."openingBalanceDate" IS NOT DISTINCT FROM OLD."openingBalanceDate") THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'customers' THEN
    SELECT COALESCE(SUM(l."debit" - l."credit"), 0), MIN(e."date") INTO v_amount, v_date
      FROM "journal_entry_lines" l JOIN "journal_entries" e ON e."id" = l."journalEntryId"
     WHERE l."customerId" = NEW."id" AND e."source" = 'OPENING_BALANCE' AND e."status" = 'POSTED' AND e."reversalOfId" IS NULL;
  ELSE
    SELECT COALESCE(SUM(l."credit" - l."debit"), 0), MIN(e."date") INTO v_amount, v_date
      FROM "journal_entry_lines" l JOIN "journal_entries" e ON e."id" = l."journalEntryId"
     WHERE l."supplierId" = NEW."id" AND e."source" = 'OPENING_BALANCE' AND e."status" = 'POSTED' AND e."reversalOfId" IS NULL;
  END IF;
  IF NEW."openingBalance" = v_amount AND NEW."openingBalanceDate" IS NOT DISTINCT FROM v_date THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'DMS_OPENING_BALANCE_POSTED: the opening balance of % was posted on % and cannot be changed; correct it by reversal', TG_TABLE_NAME, OLD."openingBalanceDate"
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
