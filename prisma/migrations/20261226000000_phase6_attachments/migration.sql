-- =============================================================================
-- Phase 6 Step 4 (H4; OD-45 (a), OD-46 (a); docs/PHASE6_PLAN.md §6, §17): scans and photos kept with a document.
-- The table was prepared in Phase 1 and never used. It gets the file's SHA-256, its rules and its guards:
--   * documents: purchase, supplier payment, expense, income, voucher; at most 5 files each; PDF, JPEG, PNG, WebP; 5 MB;
--   * rows are written only by the application, never changed, and removed only while the document is a draft;
--   * a draft is not deleted while files still belong to it (the application removes them first).
-- If the table holds rows, the migration stops and changes nothing. Forward-only; no existing migration is edited.
-- =============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "attachments") THEN
    RAISE EXCEPTION 'DMS_ATTACHMENTS_NOT_EMPTY: the table "attachments" was never used by the application but holds rows. Nothing was changed. Show them to the owner first';
  END IF;
END $$;

ALTER TABLE "attachments" ADD COLUMN "sha256" TEXT NOT NULL;
ALTER TABLE "attachments" ALTER COLUMN "uploadedBy" SET NOT NULL;
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_uploadedBy_fkey" FOREIGN KEY ("uploadedBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "attachments_storagePath_key" ON "attachments"("storagePath");

ALTER TABLE "attachments"
  ADD CONSTRAINT "attachments_entity" CHECK ("entity" IN ('PURCHASE', 'SUPPLIER_PAYMENT', 'EXPENSE', 'INCOME', 'VOUCHER')),
  ADD CONSTRAINT "attachments_size" CHECK ("sizeBytes" BETWEEN 1 AND 5242880),
  ADD CONSTRAINT "attachments_sha256" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "attachments_file_name" CHECK (char_length("fileName") BETWEEN 1 AND 160 AND "fileName" !~ '[[:cntrl:]/\\]'),
  -- The stored name is random; its ending belongs to the type that was found in the content.
  ADD CONSTRAINT "attachments_storage" CHECK ("storagePath" ~ '^attachments/[0-9a-f]{32}\.(pdf|jpg|png|webp)$'
    AND "mimeType" = CASE split_part("storagePath", '.', 2) WHEN 'pdf' THEN 'application/pdf' WHEN 'jpg' THEN 'image/jpeg' WHEN 'png' THEN 'image/png' WHEN 'webp' THEN 'image/webp' END);

-- The status of the document a file belongs to, or NULL when there is none. The document's row is locked, so that
-- counting its files, posting it and deleting it wait for one another.
CREATE FUNCTION dms_lock_attachment_document(p_entity TEXT, p_id TEXT) RETURNS TEXT LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v TEXT;
BEGIN
  CASE p_entity
    WHEN 'PURCHASE' THEN SELECT "status"::text INTO v FROM "purchases" WHERE "id" = p_id FOR UPDATE;
    WHEN 'SUPPLIER_PAYMENT' THEN SELECT "status"::text INTO v FROM "purchase_payments" WHERE "id" = p_id FOR UPDATE;
    WHEN 'EXPENSE' THEN SELECT "status"::text INTO v FROM "expenses" WHERE "id" = p_id FOR UPDATE;
    WHEN 'INCOME' THEN SELECT "status"::text INTO v FROM "incomes" WHERE "id" = p_id FOR UPDATE;
    WHEN 'VOUCHER' THEN SELECT "status"::text INTO v FROM "transactions" WHERE "id" = p_id FOR UPDATE;
    ELSE v := NULL;
  END CASE;
  RETURN v;
END $$;

CREATE FUNCTION dms_guard_attachment() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_status TEXT;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: an attachment is never changed or replaced' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT dms_app_attested() THEN
    RAISE EXCEPTION 'DMS_ATTACHMENT_INTEGRITY: attachments are written only by the application' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    v_status := dms_lock_attachment_document(OLD."entity", OLD."entityId");
    IF v_status IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'DMS_ATTACHMENT: a file is removed only while its document is a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  v_status := dms_lock_attachment_document(NEW."entity", NEW."entityId");
  IF v_status IS NULL THEN
    RAISE EXCEPTION 'DMS_ATTACHMENT: the document of this file does not exist' USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT COUNT(*) FROM "attachments" WHERE "entity" = NEW."entity" AND "entityId" = NEW."entityId") >= 5 THEN
    RAISE EXCEPTION 'DMS_ATTACHMENT: a document holds at most 5 files' USING ERRCODE = 'check_violation';
  END IF;
  NEW."createdAt" := clock_timestamp();
  RETURN NEW;
END $$;

CREATE TRIGGER "attachments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "attachments" FOR EACH ROW EXECUTE FUNCTION dms_guard_attachment();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "attachments" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();

CREATE FUNCTION dms_guard_document_files() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "attachments" WHERE "entity" = TG_ARGV[0] AND "entityId" = OLD."id") THEN
    RAISE EXCEPTION 'DMS_ATTACHMENT: files still belong to this draft; they are removed first' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

-- Only these two have drafts; the others are never deleted.
CREATE TRIGGER "purchases_files" AFTER DELETE ON "purchases" FOR EACH ROW EXECUTE FUNCTION dms_guard_document_files('PURCHASE');
CREATE TRIGGER "transactions_files" AFTER DELETE ON "transactions" FOR EACH ROW EXECUTE FUNCTION dms_guard_document_files('VOUCHER');
