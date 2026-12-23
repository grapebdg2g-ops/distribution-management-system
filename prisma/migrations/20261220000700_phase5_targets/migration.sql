-- Phase 5 Step 5 — Targets and performance (docs/PHASE5_PLAN.md M4; docs/PHASE5_STEP5_PLAN.md, owner decisions T1–T15,
-- U1–U5 of 17-12-2026). Forward-only. Brings the Phase 1 table "sales_targets" into use:
--   * one target per SR/DSR and calendar month (the existing unique (repId, periodStart)); sales and collection target ≥ 0;
--   * managed by users holding sr:EDIT (T3), no second-person approval (T3b);
--   * never deleted, zero instead (T5); rep and month never change;
--   * a new target only for an ACTIVE rep (T8); an existing one stays editable while unfrozen (U4);
--   * frozen once the rep's commission statement for that month is POSTED (P5-Q10, T4): no insert, no update (T5).
--     The freeze is checked when the row is written and again at COMMIT; both checks share-lock the statement row,
--     so a concurrent approval and a target change serialize (docs/PHASE5_STEP5_PLAN.md §5).
-- Achievement is never stored: it is computed from posted documents (R8). No existing object is changed.

-- ---------- Existing rows must already fit the new rules: never altered silently -----------------------------
DO $$
DECLARE n INT;
BEGIN
  SELECT COUNT(*) INTO n FROM "sales_targets"
   WHERE "periodStart" <> date_trunc('month', "periodStart")::date
      OR "periodEnd" <> (date_trunc('month', "periodStart") + interval '1 month - 1 day')::date
      OR "salesTarget" < 0 OR "collectionTarget" < 0;
  IF n > 0 THEN
    RAISE EXCEPTION 'DMS_TARGET_MIGRATION: % existing target row(s) are not whole calendar months or have negative amounts; correct them before upgrading', n;
  END IF;
END $$;

-- ---------- Columns ---------------------------------------------------------------------------------------------
ALTER TABLE "sales_targets"
  ADD COLUMN "note" TEXT,
  ADD COLUMN "createdById" TEXT,          -- null only for a row from before Phase 5
  ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "updatedById" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMP(3);

ALTER TABLE "sales_targets" ADD CONSTRAINT "sales_targets_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sales_targets" ADD CONSTRAINT "sales_targets_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- Checks --------------------------------------------------------------------------------------------
ALTER TABLE "sales_targets" ADD CONSTRAINT "sales_targets_month_start" CHECK ("periodStart" = date_trunc('month', "periodStart")::date);
ALTER TABLE "sales_targets" ADD CONSTRAINT "sales_targets_month_end"
  CHECK ("periodEnd" = (date_trunc('month', "periodStart") + interval '1 month - 1 day')::date);
ALTER TABLE "sales_targets" ADD CONSTRAINT "sales_targets_amounts" CHECK ("salesTarget" >= 0 AND "collectionTarget" >= 0);

-- ---------- Freeze: the rep's commission statement of the month is POSTED (share-locks the statement row) --------
CREATE OR REPLACE FUNCTION dms_sales_target_frozen(p_rep TEXT, p_month DATE) RETURNS TEXT AS $$
DECLARE v_status TEXT; v_no TEXT;
BEGIN
  SELECT "status"::text, "statementNo" INTO v_status, v_no FROM "commission_statements"
   WHERE "repId" = p_rep AND "month" = p_month FOR SHARE;
  IF FOUND AND v_status = 'POSTED' THEN RETURN v_no; END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION dms_guard_sales_target() RETURNS trigger AS $$
DECLARE v_status TEXT; v_no TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_TARGET_IMMUTABLE: a target is never deleted; set its amounts to zero (T5)' USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT "status"::text INTO v_status FROM "sales_representatives" WHERE "id" = NEW."repId" FOR SHARE;
    IF NOT FOUND OR v_status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'DMS_TARGET_REP_INACTIVE: a new target is set only for an active SR/DSR (T8)' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."createdById" IS NULL OR NOT dms_approver_can(NEW."createdById", 'sr', 'EDIT') THEN
      RAISE EXCEPTION 'DMS_TARGET_INVALID: a target is set by a user holding sr:EDIT (T3)' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."updatedById" IS NOT NULL OR NEW."updatedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_TARGET_INVALID: a new target has no update fields' USING ERRCODE = 'check_violation';
    END IF;
    NEW."createdAt" := clock_timestamp();
  ELSE
    IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
    IF NEW."id" <> OLD."id" OR NEW."repId" <> OLD."repId" OR NEW."periodStart" <> OLD."periodStart" OR NEW."periodEnd" <> OLD."periodEnd"
       OR NEW."createdById" IS DISTINCT FROM OLD."createdById" OR NEW."createdAt" <> OLD."createdAt" THEN
      RAISE EXCEPTION 'DMS_TARGET_IMMUTABLE: a target keeps its SR/DSR and month' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."updatedById" IS NULL OR NOT dms_approver_can(NEW."updatedById", 'sr', 'EDIT') THEN
      RAISE EXCEPTION 'DMS_TARGET_INVALID: a target is changed by a user holding sr:EDIT (T3)' USING ERRCODE = 'check_violation';
    END IF;
    NEW."updatedAt" := clock_timestamp();
  END IF;

  v_no := dms_sales_target_frozen(NEW."repId", NEW."periodStart");
  IF v_no IS NOT NULL THEN
    RAISE EXCEPTION 'DMS_TARGET_FROZEN: targets of this SR/DSR for % are frozen: commission statement % is posted (P5-Q10, T4, T5)',
      to_char(NEW."periodStart", 'Mon YYYY'), v_no USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "sales_targets_guard" BEFORE INSERT OR UPDATE OR DELETE ON "sales_targets"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_sales_target();

-- At COMMIT, the month is still not frozen (a statement posted while this transaction was open wins).
CREATE OR REPLACE FUNCTION dms_check_sales_target_freeze() RETURNS trigger AS $$
DECLARE v_no TEXT;
BEGIN
  v_no := dms_sales_target_frozen(NEW."repId", NEW."periodStart");
  IF v_no IS NOT NULL THEN
    RAISE EXCEPTION 'DMS_TARGET_FROZEN: targets of this SR/DSR for % are frozen: commission statement % is posted (P5-Q10, T4, T5)',
      to_char(NEW."periodStart", 'Mon YYYY'), v_no USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "sales_targets_freeze_at_commit"
  AFTER INSERT OR UPDATE ON "sales_targets"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dms_check_sales_target_freeze();

-- ---------- No TRUNCATE (as migration 20261219000900) -------------------------------------------------------------
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "sales_targets" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
