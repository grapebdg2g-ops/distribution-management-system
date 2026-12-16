-- =============================================================================
-- Phase 4 (Accounting), migration C: Chart of Accounts protection (owner decision D3, C5).
--   * system accounts: only the name may change (code, type, parent, systemKey, group / leaf,
--     normal balance and active flag are fixed). Exception: VAT Input / VAT Output are switched
--     on and off by the VAT setting, as since Phase 1;
--   * an account with postings keeps its code, type, normal balance, parent and group / leaf
--     kind, so history keeps its meaning; its name may change (audited by the service);
--   * deactivation only at a zero balance (a group: only when none of its accounts is active);
--   * deletion only of a non-system account that was never posted to;
--   * a parent is always a group account of the same type.
-- =============================================================================

CREATE OR REPLACE FUNCTION dms_coa_guard() RETURNS trigger AS $$
DECLARE p RECORD; v_used BOOLEAN; v_bal NUMERIC;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."isSystem" THEN
      RAISE EXCEPTION 'DMS_ACCOUNT_PROTECTED: system accounts cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "journal_entry_lines" WHERE "accountId" = OLD."id") THEN
      RAISE EXCEPTION 'DMS_ACCOUNT_PROTECTED: an account with postings cannot be deleted; deactivate it instead' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW."parentId" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."parentId" IS DISTINCT FROM OLD."parentId" OR NEW."type" <> OLD."type") THEN
    SELECT "isGroup", "type" INTO p FROM "chart_of_accounts" WHERE "id" = NEW."parentId";
    IF NOT p."isGroup" OR p."type" <> NEW."type" THEN
      RAISE EXCEPTION 'DMS_ACCOUNT_INVALID: the parent must be a group account of the same type' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;

  IF OLD."isSystem" THEN
    IF (NEW."code", NEW."type", NEW."parentId", NEW."systemKey", NEW."isSystem", NEW."isGroup", NEW."normalBalance")
       IS DISTINCT FROM (OLD."code", OLD."type", OLD."parentId", OLD."systemKey", OLD."isSystem", OLD."isGroup", OLD."normalBalance")
       OR (NEW."isActive" <> OLD."isActive" AND OLD."systemKey" NOT IN ('VAT_INPUT', 'VAT_OUTPUT')) THEN
      RAISE EXCEPTION 'DMS_ACCOUNT_PROTECTED: only the name of a system account can be changed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."isSystem" OR NEW."systemKey" IS NOT NULL THEN
    RAISE EXCEPTION 'DMS_ACCOUNT_PROTECTED: an account cannot be turned into a system account' USING ERRCODE = 'check_violation';
  END IF;

  v_used := EXISTS (SELECT 1 FROM "journal_entry_lines" WHERE "accountId" = OLD."id");
  IF v_used AND (NEW."code", NEW."type", NEW."normalBalance", NEW."parentId", NEW."isGroup")
       IS DISTINCT FROM (OLD."code", OLD."type", OLD."normalBalance", OLD."parentId", OLD."isGroup") THEN
    RAISE EXCEPTION 'DMS_ACCOUNT_PROTECTED: the code, type, normal balance and parent of an account with postings cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."isGroup" <> OLD."isGroup" OR NEW."type" <> OLD."type")
     AND EXISTS (SELECT 1 FROM "chart_of_accounts" WHERE "parentId" = OLD."id") THEN
    RAISE EXCEPTION 'DMS_ACCOUNT_PROTECTED: a group with accounts under it cannot change its type or become a posting account'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD."isActive" AND NOT NEW."isActive" THEN
    IF OLD."isGroup" THEN
      IF EXISTS (SELECT 1 FROM "chart_of_accounts" WHERE "parentId" = OLD."id" AND "isActive") THEN
        RAISE EXCEPTION 'DMS_ACCOUNT_PROTECTED: deactivate the accounts under this group first' USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      SELECT COALESCE(SUM("debit" - "credit"), 0) INTO v_bal FROM "journal_entry_lines" WHERE "accountId" = OLD."id";
      IF v_bal <> 0 THEN
        RAISE EXCEPTION 'DMS_ACCOUNT_PROTECTED: an account can be deactivated only when its balance is zero' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "coa_guard" BEFORE INSERT OR UPDATE OR DELETE ON "chart_of_accounts"
  FOR EACH ROW EXECUTE FUNCTION dms_coa_guard();

-- Money accounts: deactivated only at a zero balance; the kind and the ledger account never change.
CREATE OR REPLACE FUNCTION dms_money_account_guard() RETURNS trigger AS $$
DECLARE v_bal NUMERIC;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM "journal_entry_lines" WHERE "accountId" = OLD."coaId") THEN
      RAISE EXCEPTION 'DMS_ACCOUNT_PROTECTED: a money account with postings cannot be deleted; deactivate it instead' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW."coaId" <> OLD."coaId" OR NEW."kind" <> OLD."kind" THEN
    RAISE EXCEPTION 'DMS_ACCOUNT_PROTECTED: the kind and ledger account of a money account cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."isActive" AND NOT NEW."isActive" THEN
    SELECT COALESCE(SUM("debit" - "credit"), 0) INTO v_bal FROM "journal_entry_lines" WHERE "accountId" = OLD."coaId";
    IF v_bal <> 0 THEN
      RAISE EXCEPTION 'DMS_ACCOUNT_PROTECTED: a money account can be deactivated only when its balance is zero' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "money_account_guard" BEFORE UPDATE OR DELETE ON "accounts"
  FOR EACH ROW EXECUTE FUNCTION dms_money_account_guard();
