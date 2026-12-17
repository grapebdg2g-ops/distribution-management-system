-- =============================================================================
-- Phase 5 (Business operations), migration B: posting rules shared by every Phase 5 document and the
-- approval rule for the new approval types (docs/PHASE5_PLAN.md §5, §8, §10). No existing row is changed.
-- =============================================================================

-- ---------- SR/DSR Receivable (1250) and Commission Payable (2300), checked at COMMIT -------------
-- Every line names the rep (sub-ledger per SR/DSR), and only the SR/DSR cash and commission documents
-- post to these accounts (D10: vouchers, expenses and income stay refused by migration 20261219000100).
-- A reversal copies the lines of the entry it reverses, so it is allowed when that entry was allowed.
CREATE OR REPLACE FUNCTION dms_rep_account_sources(p_key TEXT) RETURNS TEXT[] AS $$
  SELECT CASE p_key
    WHEN 'SR_RECEIVABLE' THEN ARRAY['SR_COLLECTION', 'SR_DEPOSIT', 'SR_WRITE_OFF', 'COMMISSION_OFFSET']
    WHEN 'COMMISSION_PAYABLE' THEN ARRAY['COMMISSION', 'COMMISSION_OFFSET', 'COMMISSION_PAYMENT']
  END
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION dms_check_rep_account_line() RETURNS trigger AS $$
DECLARE v_key TEXT; v_name TEXT; v_source TEXT; v_orig_source TEXT;
BEGIN
  SELECT "systemKey", "name" INTO v_key, v_name FROM "chart_of_accounts" WHERE "id" = NEW."accountId";
  IF v_key IS NULL OR v_key NOT IN ('SR_RECEIVABLE', 'COMMISSION_PAYABLE') THEN RETURN NULL; END IF;
  IF NEW."salesRepId" IS NULL THEN
    RAISE EXCEPTION 'DMS_ACCOUNT_RESTRICTED: a line on % must name the SR/DSR', v_name USING ERRCODE = 'check_violation';
  END IF;
  SELECT e."source"::text, o."source"::text INTO v_source, v_orig_source
    FROM "journal_entries" e LEFT JOIN "journal_entries" o ON o."id" = e."reversalOfId"
   WHERE e."id" = NEW."journalEntryId";
  IF v_source = ANY (dms_rep_account_sources(v_key))
     OR (v_source = 'REVERSAL' AND v_orig_source = ANY (dms_rep_account_sources(v_key))) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'DMS_ACCOUNT_RESTRICTED: % is posted only by the SR/DSR collection, deposit, write-off, commission and offset documents (not by %)', v_name, v_source
    USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "jel_rep_accounts"
  AFTER INSERT ON "journal_entry_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_rep_account_line();

-- ---------- Who may decide (mirror of canDecide in src/server/modules/approvals/service.ts) ----
-- Phase 4 rules unchanged; Phase 5 adds:
--   commission statements, shortage write-offs, commission offsets and the above-threshold reversal requests of
--   SR deposits and field collections: sr:APPROVE AND accounting:APPROVE (B3, C3, D2, E1, F1). O1: no rule on the
--   original poster here — maker ≠ checker is enforced by the approval trigger for every type;
--   salary sheets: salary:APPROVE (B2).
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
    WHEN p_type IN ('COMMISSION_STATEMENT', 'SR_SHORTAGE_WRITE_OFF', 'COMMISSION_OFFSET', 'SR_DEPOSIT_REVERSAL', 'FIELD_COLLECTION_REVERSAL')
      THEN dms_approver_can(p_user, 'sr', 'APPROVE') AND dms_approver_can(p_user, 'accounting', 'APPROVE')
    WHEN p_type = 'SALARY_SHEET' THEN dms_approver_can(p_user, 'salary', 'APPROVE')
    ELSE true
  END
$$ LANGUAGE sql STABLE;
