-- Phase 4 final review: approval requests and audit entries are written only through the application.
--
-- Before this migration anyone holding the application's database login could INSERT an approval
-- request that was already APPROVED, decide a pending request with plain SQL, or INSERT an audit
-- entry. The database now asks every write to these two tables to be ATTESTED: the transaction must
-- carry the application's write key (setting "dms.write_key", set by the application at the start of
-- each transaction). The database keeps only the SHA-256 of the key, returned by dms_app_key_hash();
-- `npm run db:register-write-key` (run by the seed) records it. A session without the key is refused.
--
-- On top of that, approval requests follow the workflow whatever the session:
--   * a new request is PENDING and undecided, by an active user;
--   * what a request is about (type, document, reason, payload, requester, created time) never changes;
--   * PENDING → APPROVED / REJECTED only by a different, active user who holds the permissions the
--     application asks for that type (the SQL copy of canDecide); the decision time is the server's;
--   * PENDING → CANCELLED (withdrawn) without a decider;
--   * APPROVED → CANCELLED only for a sale that is still a draft (an edited draft voids its approvals);
--   * nothing else changes a decided request, and no request is ever deleted.
-- Audit entries need the key, an action and an entity; their time is the server's clock.
--
-- Limits (DATABASE.md §11): the owner of the tables can still switch triggers off or replace
-- dms_app_key_hash() with DDL (deferred to Phase 6, with separate database roles); anyone holding
-- BOTH the application server's environment and the database login can write as the application.
-- No existing row is changed by this migration.

-- ---------- The write key ----------------------------------------------------------------------
-- Until a key is registered nothing is attested, so approval and audit writes are refused (fail closed).
CREATE OR REPLACE FUNCTION dms_app_key_hash() RETURNS TEXT AS $$
  SELECT NULL::text
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION dms_app_attested() RETURNS BOOLEAN AS $$
  SELECT dms_app_key_hash() IS NOT NULL
     AND COALESCE(current_setting('dms.write_key', true), '') <> ''
     AND encode(sha256(convert_to(current_setting('dms.write_key', true), 'UTF8')), 'hex') = dms_app_key_hash()
$$ LANGUAGE sql STABLE;

-- ---------- Who may decide (mirror of canDecide in src/server/modules/approvals/service.ts) ----
-- An active user whose role holds the permission, or the Super Admin (who holds every permission).
CREATE OR REPLACE FUNCTION dms_approver_can(p_user TEXT, p_module TEXT, p_action TEXT) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM "users" u JOIN "roles" r ON r."id" = u."roleId"
    WHERE u."id" = p_user AND u."status" = 'ACTIVE'
      AND (r."code" = 'SUPER_ADMIN' OR dms_user_can(p_user, p_module, p_action)))
$$ LANGUAGE sql STABLE;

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
    ELSE true
  END
$$ LANGUAGE sql STABLE;

-- ---------- Approval requests -------------------------------------------------------------------
CREATE OR REPLACE FUNCTION dms_guard_approval_integrity() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: approval requests cannot be deleted (withdraw a pending one instead)'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT dms_app_attested() THEN
    RAISE EXCEPTION 'DMS_APPROVAL_INTEGRITY: approval requests are created and decided only through the application approval workflow'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' OR NEW."decidedById" IS NOT NULL OR NEW."decidedAt" IS NOT NULL OR NEW."decisionNote" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_APPROVAL_INTEGRITY: a new approval request must be PENDING and undecided'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "users" WHERE "id" = NEW."requestedById" AND "status" = 'ACTIVE') THEN
      RAISE EXCEPTION 'DMS_APPROVAL_INTEGRITY: the requester must be an active user'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW."createdAt" := clock_timestamp();
    RETURN NEW;
  END IF;

  -- UPDATE. Writing the same values back changes nothing.
  IF NEW IS NOT DISTINCT FROM OLD THEN
    RETURN NEW;
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."type" <> OLD."type" OR NEW."entity" <> OLD."entity" OR NEW."entityId" <> OLD."entityId"
     OR NEW."reason" <> OLD."reason" OR NEW."payload"::text IS DISTINCT FROM OLD."payload"::text
     OR NEW."requestedById" <> OLD."requestedById" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: the type, document, reason, payload and requester of an approval request cannot change'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD."status" = 'PENDING' AND NEW."status" IN ('APPROVED', 'REJECTED') THEN
    IF NEW."decidedById" IS NULL THEN
      RAISE EXCEPTION 'DMS_APPROVAL_INTEGRITY: a decision needs the deciding user' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."decidedById" = NEW."requestedById" THEN
      RAISE EXCEPTION 'DMS_APPROVAL_INTEGRITY: approval_not_self — nobody can approve or reject their own request'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT dms_may_decide(NEW."decidedById", NEW."type"::text, NEW."entity", NEW."entityId") THEN
      RAISE EXCEPTION 'DMS_APPROVAL_INTEGRITY: the deciding user is not an active user allowed to decide % requests', NEW."type"
        USING ERRCODE = 'check_violation';
    END IF;
    NEW."decidedAt" := clock_timestamp();
    RETURN NEW;
  END IF;

  IF OLD."status" = 'PENDING' AND NEW."status" = 'CANCELLED'
     AND NEW."decidedById" IS NULL AND NEW."decidedAt" IS NULL THEN
    RETURN NEW;
  END IF;

  -- An edited or deleted draft sale voids the approvals it had (src/server/modules/sales/service.ts).
  IF OLD."status" = 'APPROVED' AND NEW."status" = 'CANCELLED' AND OLD."entity" = 'Sale'
     AND NEW."decidedById" IS NOT DISTINCT FROM OLD."decidedById" AND NEW."decidedAt" IS NOT DISTINCT FROM OLD."decidedAt"
     AND EXISTS (SELECT 1 FROM "sales" s WHERE s."id" = OLD."entityId" AND s."status" = 'DRAFT') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'DMS_IMMUTABLE: approval request % cannot go from % to % this way (a decided request never changes)',
    OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "approval_requests_integrity" BEFORE INSERT OR UPDATE OR DELETE ON "approval_requests"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_approval_integrity();

-- ---------- Audit log -----------------------------------------------------------------------------
-- UPDATE, DELETE and TRUNCATE stay refused (migrations 20261215000100 and 20261219000900).
CREATE OR REPLACE FUNCTION dms_guard_audit_insert() RETURNS trigger AS $$
BEGIN
  IF NOT dms_app_attested() THEN
    RAISE EXCEPTION 'DMS_AUDIT_INTEGRITY: audit entries are written only by the application'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF btrim(COALESCE(NEW."action", '')) = '' OR btrim(COALESCE(NEW."entity", '')) = '' THEN
    RAISE EXCEPTION 'DMS_AUDIT_INTEGRITY: an audit entry needs an action and an entity' USING ERRCODE = 'check_violation';
  END IF;
  NEW."createdAt" := clock_timestamp();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "audit_logs_integrity" BEFORE INSERT ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_audit_insert();
