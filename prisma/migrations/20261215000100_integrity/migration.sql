-- =============================================================================
-- Integrity rules that must hold even if application code has a bug.
-- (Hand-written; Prisma schema language cannot express these.)
-- =============================================================================

-- ---------- Journal lines: exactly one positive side --------------------------
ALTER TABLE "journal_entry_lines"
  ADD CONSTRAINT "jel_one_side" CHECK ("debit" >= 0 AND "credit" >= 0 AND (("debit" = 0) <> ("credit" = 0)));

ALTER TABLE "journal_entries"
  ADD CONSTRAINT "je_totals_balanced" CHECK ("totalDebit" = "totalCredit" AND "totalDebit" > 0);

-- ---------- Every entry must balance (checked at COMMIT) ----------------------
CREATE OR REPLACE FUNCTION dms_assert_journal_balanced() RETURNS trigger AS $$
DECLARE
  v_dr NUMERIC; v_cr NUMERIC; v_hdr_dr NUMERIC; v_hdr_cr NUMERIC;
BEGIN
  SELECT COALESCE(SUM("debit"),0), COALESCE(SUM("credit"),0) INTO v_dr, v_cr
    FROM "journal_entry_lines" WHERE "journalEntryId" = NEW."journalEntryId";
  SELECT "totalDebit", "totalCredit" INTO v_hdr_dr, v_hdr_cr
    FROM "journal_entries" WHERE "id" = NEW."journalEntryId";
  IF v_dr <> v_cr THEN
    RAISE EXCEPTION 'DMS_UNBALANCED_JOURNAL: entry % debit % <> credit %', NEW."journalEntryId", v_dr, v_cr
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_dr <> v_hdr_dr OR v_cr <> v_hdr_cr THEN
    RAISE EXCEPTION 'DMS_JOURNAL_HEADER_MISMATCH: entry % lines %/% header %/%', NEW."journalEntryId", v_dr, v_cr, v_hdr_dr, v_hdr_cr
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "jel_balanced"
  AFTER INSERT ON "journal_entry_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_assert_journal_balanced();

-- ---------- Lines: postable account, same date as header ----------------------
CREATE OR REPLACE FUNCTION dms_check_journal_line() RETURNS trigger AS $$
DECLARE v_group BOOLEAN; v_active BOOLEAN; v_date DATE;
BEGIN
  SELECT "isGroup", "isActive" INTO v_group, v_active FROM "chart_of_accounts" WHERE "id" = NEW."accountId";
  IF v_group THEN
    RAISE EXCEPTION 'DMS_GROUP_ACCOUNT: cannot post to group account %', NEW."accountId" USING ERRCODE = 'check_violation';
  END IF;
  IF NOT v_active THEN
    RAISE EXCEPTION 'DMS_INACTIVE_ACCOUNT: cannot post to inactive account %', NEW."accountId" USING ERRCODE = 'check_violation';
  END IF;
  SELECT "date" INTO v_date FROM "journal_entries" WHERE "id" = NEW."journalEntryId";
  IF NEW."date" <> v_date THEN
    RAISE EXCEPTION 'DMS_LINE_DATE_MISMATCH' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "jel_check_line" BEFORE INSERT ON "journal_entry_lines"
  FOR EACH ROW EXECUTE FUNCTION dms_check_journal_line();

-- ---------- Entries: date inside an open financial year -----------------------
CREATE OR REPLACE FUNCTION dms_check_journal_period() RETURNS trigger AS $$
DECLARE v_start DATE; v_end DATE; v_closed BOOLEAN;
BEGIN
  SELECT "startDate", "endDate", "isClosed" INTO v_start, v_end, v_closed
    FROM "financial_years" WHERE "id" = NEW."financialYearId";
  IF NEW."date" < v_start OR NEW."date" > v_end THEN
    RAISE EXCEPTION 'DMS_DATE_OUTSIDE_FY: % not in financial year', NEW."date" USING ERRCODE = 'check_violation';
  END IF;
  IF v_closed THEN
    RAISE EXCEPTION 'DMS_FY_CLOSED: financial year is closed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "je_check_period" BEFORE INSERT ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION dms_check_journal_period();

-- ---------- Append-only ledgers ----------------------------------------------
CREATE OR REPLACE FUNCTION dms_raise_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'DMS_IMMUTABLE: % rows cannot be updated or deleted; post a reversal instead', TG_TABLE_NAME;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "jel_immutable" BEFORE UPDATE OR DELETE ON "journal_entry_lines"
  FOR EACH ROW EXECUTE FUNCTION dms_raise_immutable();
CREATE TRIGGER "sm_immutable" BEFORE UPDATE OR DELETE ON "stock_movements"
  FOR EACH ROW EXECUTE FUNCTION dms_raise_immutable();
CREATE TRIGGER "audit_immutable" BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION dms_raise_immutable();
CREATE TRIGGER "login_history_immutable" BEFORE UPDATE OR DELETE ON "login_history"
  FOR EACH ROW EXECUTE FUNCTION dms_raise_immutable();

-- journal_entries: never deleted; only status POSTED -> REVERSED may change
CREATE OR REPLACE FUNCTION dms_guard_journal_entry() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: journal entries cannot be deleted';
  END IF;
  IF NEW."status" = 'REVERSED' AND OLD."status" = 'POSTED'
     AND NEW."entryNo" = OLD."entryNo" AND NEW."date" = OLD."date"
     AND NEW."totalDebit" = OLD."totalDebit" AND NEW."totalCredit" = OLD."totalCredit"
     AND NEW."source" = OLD."source" AND NEW."sourceId" IS NOT DISTINCT FROM OLD."sourceId"
     AND NEW."financialYearId" = OLD."financialYearId"
     AND NEW."reversalOfId" IS NOT DISTINCT FROM OLD."reversalOfId" THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'DMS_IMMUTABLE: posted journal entries cannot be modified';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "je_guard" BEFORE UPDATE OR DELETE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_journal_entry();

-- One live posting per source document
CREATE UNIQUE INDEX "je_one_live_posting" ON "journal_entries" ("source", "sourceId")
  WHERE "sourceId" IS NOT NULL AND "reversalOfId" IS NULL AND "status" = 'POSTED';

-- ---------- Stock ledger sanity ----------------------------------------------
ALTER TABLE "stock_movements" ADD CONSTRAINT "sm_qty_nonzero" CHECK ("qty" <> 0);
ALTER TABLE "stock_movements" ADD CONSTRAINT "sm_cost_nonneg" CHECK ("unitCost" >= 0);
ALTER TABLE "inventory" ADD CONSTRAINT "inv_cost_nonneg" CHECK ("avgCost" >= 0);

-- ---------- Document line sanity ---------------------------------------------
ALTER TABLE "purchase_items" ADD CONSTRAINT "pi_positive" CHECK ("qty" > 0 AND "rate" >= 0 AND "discount" >= 0 AND "landedUnitCost" >= 0);
ALTER TABLE "purchase_costs" ADD CONSTRAINT "pc_positive" CHECK ("amount" > 0);
ALTER TABLE "purchase_return_items" ADD CONSTRAINT "pri_positive" CHECK ("qty" > 0 AND "rate" >= 0);
ALTER TABLE "sale_items" ADD CONSTRAINT "si_positive" CHECK ("qty" > 0 AND "rate" >= 0 AND "discount" >= 0 AND "unitCost" >= 0);
ALTER TABLE "sales_return_items" ADD CONSTRAINT "sri_positive" CHECK ("qty" > 0 AND "rate" >= 0 AND "unitCost" >= 0);
ALTER TABLE "sales_order_items" ADD CONSTRAINT "soi_positive" CHECK ("qty" > 0 AND "rate" >= 0 AND "invoicedQty" >= 0 AND "invoicedQty" <= "qty");
ALTER TABLE "purchases" ADD CONSTRAINT "p_nonneg" CHECK ("grandTotal" >= 0 AND "discount" >= 0 AND "additionalCost" >= 0);
ALTER TABLE "sales" ADD CONSTRAINT "s_nonneg" CHECK ("grandTotal" >= 0 AND "invoiceDiscount" >= 0 AND "deliveryCharge" >= 0 AND "paidAtSale" >= 0 AND "paidAtSale" <= "grandTotal");
ALTER TABLE "purchase_payments" ADD CONSTRAINT "pp_positive" CHECK ("amount" > 0);
ALTER TABLE "sales_payments" ADD CONSTRAINT "sp_positive" CHECK ("amount" > 0);
ALTER TABLE "purchase_payment_allocations" ADD CONSTRAINT "ppa_positive" CHECK ("amount" > 0);
ALTER TABLE "sales_payment_allocations" ADD CONSTRAINT "spa_positive" CHECK ("amount" > 0);
ALTER TABLE "expenses" ADD CONSTRAINT "exp_positive" CHECK ("amount" > 0);
ALTER TABLE "incomes" ADD CONSTRAINT "inc_positive" CHECK ("amount" > 0);
ALTER TABLE "customers" ADD CONSTRAINT "cust_credit_nonneg" CHECK ("creditLimit" >= 0);
ALTER TABLE "products" ADD CONSTRAINT "prod_prices_nonneg" CHECK ("purchasePrice" >= 0 AND "wholesalePrice" >= 0 AND "retailPrice" >= 0 AND "minStock" >= 0);
ALTER TABLE "document_sequences" ADD CONSTRAINT "seq_positive" CHECK ("nextNumber" >= 1 AND "padding" BETWEEN 1 AND 12);

-- ---------- Maker-checker -----------------------------------------------------
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_not_self" CHECK ("decidedById" IS NULL OR "decidedById" <> "requestedById");
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "adj_not_self_approved" CHECK ("approvedById" IS NULL OR "approvedById" <> "createdById");

-- ---------- Singletons / periods ---------------------------------------------
ALTER TABLE "financial_years" ADD CONSTRAINT "fy_range" CHECK ("endDate" > "startDate");
ALTER TABLE "financial_years" ADD CONSTRAINT "fy_no_overlap"
  EXCLUDE USING gist (daterange("startDate", "endDate", '[]') WITH &&);
CREATE UNIQUE INDEX "fy_single_current" ON "financial_years" ("isCurrent") WHERE "isCurrent";
CREATE UNIQUE INDEX "warehouse_single_default" ON "warehouses" ("isDefault") WHERE "isDefault";
CREATE UNIQUE INDEX "customer_single_walkin" ON "customers" ("isWalkIn") WHERE "isWalkIn";
CREATE UNIQUE INDEX "company_singleton" ON "company" ((true));
