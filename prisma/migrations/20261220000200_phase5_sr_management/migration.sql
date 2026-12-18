-- =============================================================================
-- Phase 5 (Business operations), migration C: SR/DSR management (docs/PHASE5_PLAN.md M1; P5-Q2 – Q5, B1, B5, B6).
--   * managed areas (unique normalised name, active / inactive, never deleted once used);
--   * area on reps and customers (the Phase 3 free-text "area" columns stay unchanged, for history);
--   * DSR -> SR hierarchy, one level, no cycles;
--   * a rep cannot be deactivated while it has an SR Receivable or Commission Payable balance,
--     active customer assignments or active DSRs;
--   * customer assignment history with exactly one active rep per customer;
--   * an invoice is posted only with the customer's active rep at that moment (B6).
-- No existing row is changed. The Phase 3 table "rep_customer_assignments" (never used) stays as it is.
-- =============================================================================

-- ---------- Areas (P5-Q3, B1) ----------------------------------------------------------------
CREATE TABLE "areas" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "description" TEXT,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "areas_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "areas_nameKey_key" ON "areas"("nameKey");
-- The key is the name trimmed, inner spaces collapsed and lower-cased: "Mirpur  10" = "mirpur 10".
ALTER TABLE "areas" ADD CONSTRAINT "areas_name_key_normalised"
  CHECK ("nameKey" = lower(regexp_replace(btrim("name"), '\s+', ' ', 'g')) AND btrim("name") <> '');

-- Areas are never deleted (they are deactivated instead).
CREATE OR REPLACE FUNCTION dms_guard_area() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'DMS_IMMUTABLE: areas are never deleted; deactivate the area instead';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "areas_no_delete" BEFORE DELETE ON "areas" FOR EACH ROW EXECUTE FUNCTION dms_guard_area();

ALTER TABLE "sales_representatives" ADD COLUMN "areaId" TEXT;
ALTER TABLE "sales_representatives" ADD CONSTRAINT "sales_representatives_areaId_fkey"
  FOREIGN KEY ("areaId") REFERENCES "areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "sales_representatives_areaId_idx" ON "sales_representatives"("areaId");

ALTER TABLE "customers" ADD COLUMN "areaId" TEXT;
ALTER TABLE "customers" ADD CONSTRAINT "customers_areaId_fkey"
  FOREIGN KEY ("areaId") REFERENCES "areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "customers_areaId_idx" ON "customers"("areaId");

-- An inactive area cannot be given to a rep or customer; one already holding it keeps it (history).
CREATE OR REPLACE FUNCTION dms_check_area_active() RETURNS trigger AS $$
BEGIN
  IF NEW."areaId" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."areaId" IS DISTINCT FROM OLD."areaId")
     AND NOT EXISTS (SELECT 1 FROM "areas" WHERE "id" = NEW."areaId" AND "status" = 'ACTIVE') THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: the area is inactive and cannot be given to a new rep or customer' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "sales_representatives_area_active" BEFORE INSERT OR UPDATE OF "areaId" ON "sales_representatives"
  FOR EACH ROW EXECUTE FUNCTION dms_check_area_active();
CREATE TRIGGER "customers_area_active" BEFORE INSERT OR UPDATE OF "areaId" ON "customers"
  FOR EACH ROW EXECUTE FUNCTION dms_check_area_active();

-- ---------- Customer assignments with history (P5-Q4, B5) ------------------------------------
CREATE TABLE "customer_rep_assignments" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedById" TEXT NOT NULL,
    "startReason" TEXT NOT NULL,
    "endedAt" TIMESTAMP(3),
    "endedById" TEXT,
    "endReason" TEXT,
    CONSTRAINT "customer_rep_assignments_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "customer_rep_assignments" ADD CONSTRAINT "customer_rep_assignments_customerId_fkey"
  FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_rep_assignments" ADD CONSTRAINT "customer_rep_assignments_repId_fkey"
  FOREIGN KEY ("repId") REFERENCES "sales_representatives"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_rep_assignments" ADD CONSTRAINT "customer_rep_assignments_startedById_fkey"
  FOREIGN KEY ("startedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_rep_assignments" ADD CONSTRAINT "customer_rep_assignments_endedById_fkey"
  FOREIGN KEY ("endedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "customer_rep_assignments_customerId_startedAt_idx" ON "customer_rep_assignments"("customerId", "startedAt");
CREATE INDEX "customer_rep_assignments_repId_endedAt_idx" ON "customer_rep_assignments"("repId", "endedAt");
-- Exactly one active rep per customer (database unique rule).
CREATE UNIQUE INDEX "customer_rep_assignments_one_active" ON "customer_rep_assignments"("customerId") WHERE "endedAt" IS NULL;
ALTER TABLE "customer_rep_assignments" ADD CONSTRAINT "cra_reasons" CHECK (
  btrim("startReason") <> ''
  AND (("endedAt" IS NULL AND "endedById" IS NULL AND "endReason" IS NULL)
       OR ("endedAt" IS NOT NULL AND "endedById" IS NOT NULL AND btrim(COALESCE("endReason", '')) <> '' AND "endedAt" >= "startedAt"))
);

-- A new assignment names an active rep and a customer other than the Walk-in Customer. An assignment
-- is never deleted; once started, only its end (when, who, why) may be written, once. The customer row
-- is locked first, so an assignment change and an invoice posting for the same customer run one after
-- the other (see dms_check_sale_rep below).
CREATE OR REPLACE FUNCTION dms_guard_customer_rep_assignment() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: customer assignment history is never deleted';
  END IF;
  PERFORM 1 FROM "customers" WHERE "id" = NEW."customerId" FOR UPDATE;
  IF TG_OP = 'INSERT' THEN
    IF NEW."endedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: an assignment starts open and is ended later' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "customers" WHERE "id" = NEW."customerId" AND "isWalkIn") THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: the Walk-in Customer is never assigned to an SR/DSR' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "sales_representatives" WHERE "id" = NEW."repId" AND "status" = 'ACTIVE') THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: only an active SR/DSR can be assigned to a customer' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."endedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: an ended customer assignment cannot be changed';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."customerId" IS DISTINCT FROM OLD."customerId" OR NEW."repId" IS DISTINCT FROM OLD."repId"
     OR NEW."startedAt" IS DISTINCT FROM OLD."startedAt" OR NEW."startedById" IS DISTINCT FROM OLD."startedById"
     OR NEW."startReason" IS DISTINCT FROM OLD."startReason" THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: only the end of a customer assignment can be recorded';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "customer_rep_assignments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "customer_rep_assignments"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_customer_rep_assignment();

-- The customer's active rep, or NULL.
CREATE OR REPLACE FUNCTION dms_active_rep(p_customer TEXT) RETURNS TEXT AS $$
  SELECT "repId" FROM "customer_rep_assignments" WHERE "customerId" = p_customer AND "endedAt" IS NULL
$$ LANGUAGE sql STABLE;

-- ---------- Hierarchy and deactivation (P5-Q2, M1) -------------------------------------------
-- An SR has no supervisor; a DSR's supervisor, when set, is an active SR. As only an SR supervises and an
-- SR has no supervisor, there is one level and no cycle. An SR with DSRs cannot become a DSR.
-- Deactivation is refused while the rep has an SR Receivable or Commission Payable balance (from journal
-- lines), an active customer assignment or (an SR) an active DSR under it.
CREATE OR REPLACE FUNCTION dms_check_rep() RETURNS trigger AS $$
DECLARE v_balance NUMERIC;
BEGIN
  IF NEW."type" = 'SR' AND NEW."supervisorId" IS NOT NULL THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: an SR has no supervisor' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."supervisorId" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."supervisorId" IS DISTINCT FROM OLD."supervisorId") THEN
    IF NEW."supervisorId" = NEW."id" OR NOT EXISTS (
        SELECT 1 FROM "sales_representatives" WHERE "id" = NEW."supervisorId" AND "type" = 'SR' AND "status" = 'ACTIVE') THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: a DSR''s supervisor must be an active SR' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."type" = 'DSR' AND OLD."type" = 'SR'
     AND EXISTS (SELECT 1 FROM "sales_representatives" WHERE "supervisorId" = NEW."id") THEN
    RAISE EXCEPTION 'DMS_SR_INVALID: this SR supervises DSRs and cannot become a DSR' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" = 'ACTIVE' AND NEW."status" = 'INACTIVE' THEN
    IF EXISTS (SELECT 1 FROM "customer_rep_assignments" WHERE "repId" = NEW."id" AND "endedAt" IS NULL) THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: this SR/DSR still has assigned customers; reassign them first' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "sales_representatives" WHERE "supervisorId" = NEW."id" AND "status" = 'ACTIVE') THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: this SR still supervises active DSRs' USING ERRCODE = 'check_violation';
    END IF;
    SELECT COALESCE(SUM(l."debit" - l."credit"), 0) INTO v_balance
      FROM "journal_entry_lines" l JOIN "chart_of_accounts" a ON a."id" = l."accountId"
     WHERE l."salesRepId" = NEW."id" AND a."systemKey" = 'SR_RECEIVABLE';
    IF v_balance <> 0 THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: this SR/DSR has an open SR Receivable balance' USING ERRCODE = 'check_violation';
    END IF;
    SELECT COALESCE(SUM(l."credit" - l."debit"), 0) INTO v_balance
      FROM "journal_entry_lines" l JOIN "chart_of_accounts" a ON a."id" = l."accountId"
     WHERE l."salesRepId" = NEW."id" AND a."systemKey" = 'COMMISSION_PAYABLE';
    IF v_balance <> 0 THEN
      RAISE EXCEPTION 'DMS_SR_INVALID: this SR/DSR has unpaid commission' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "sales_representatives_check" BEFORE INSERT OR UPDATE ON "sales_representatives"
  FOR EACH ROW EXECUTE FUNCTION dms_check_rep();

-- SR/DSRs are never deleted (Phase 3 rule, now also in the database).
CREATE OR REPLACE FUNCTION dms_guard_rep_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'DMS_IMMUTABLE: SR/DSRs are never deleted; deactivate them instead';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "sales_representatives_no_delete" BEFORE DELETE ON "sales_representatives"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_rep_delete();

-- ---------- Invoice rep stamped at posting (B6) ----------------------------------------------
-- When a draft invoice is posted its rep must be the customer's active rep at that moment (NULL when the
-- customer has none). The customer row is locked first, as by an assignment change. Once posted, the
-- rep never changes (dms_guard_sale, Phase 3).
CREATE OR REPLACE FUNCTION dms_check_sale_rep() RETURNS trigger AS $$
DECLARE v_rep TEXT;
BEGIN
  PERFORM 1 FROM "customers" WHERE "id" = NEW."customerId" FOR UPDATE;
  v_rep := dms_active_rep(NEW."customerId");
  IF NEW."salesRepId" IS DISTINCT FROM v_rep THEN
    RAISE EXCEPTION 'DMS_SALE_INVALID: the invoice''s SR/DSR must be the customer''s assigned SR/DSR at posting (the assignment may have just changed; try again)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "sales_rep_at_posting" BEFORE UPDATE ON "sales"
  FOR EACH ROW WHEN (OLD."status" = 'DRAFT' AND NEW."status" = 'POSTED')
  EXECUTE FUNCTION dms_check_sale_rep();
