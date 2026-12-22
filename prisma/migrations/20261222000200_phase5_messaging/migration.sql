-- =============================================================================
-- Phase 5 Step 7a (docs/PHASE5_STEP7_PLAN.md §3.2): messaging outbox, templates, opt-out, reminder batches.
-- Additive only: new columns, one new table, guards. The Phase 1 tables "message_templates" and "sms_logs" were
-- never written by any code; this migration stops if either holds rows, so nothing is guessed about them.
-- =============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "sms_logs") THEN
    RAISE EXCEPTION 'DMS_MESSAGING_MIGRATION: sms_logs already holds rows; Phase 1 never wrote messages, so these rows must be reviewed before Step 7'
      USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "message_templates") THEN
    RAISE EXCEPTION 'DMS_MESSAGING_MIGRATION: message_templates already holds rows; Phase 1 never wrote templates, so these rows must be reviewed before Step 7'
      USING ERRCODE = 'check_violation';
  END IF;
END $$;

-- ---------------------------------------------------------------------------- customer opt-out (two flags, M6)
ALTER TABLE "customers"
  ADD COLUMN "smsOptOut"   BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "emailOptOut" BOOLEAN NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------- reminder batches (§6)
CREATE TABLE "message_batches" (
    "id"           TEXT NOT NULL,
    "batchNo"      TEXT NOT NULL,
    "channels"     "Channel"[] NOT NULL,
    "filters"      JSONB NOT NULL,
    "queuedCount"  INTEGER NOT NULL,
    "skippedCount" INTEGER NOT NULL,
    "skipped"      JSONB NOT NULL,
    "createdById"  TEXT NOT NULL,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_batches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "message_batches_counts" CHECK ("queuedCount" >= 0 AND "skippedCount" >= 0 AND cardinality("channels") >= 1)
);
CREATE UNIQUE INDEX "message_batches_batchNo_key" ON "message_batches"("batchNo");
CREATE INDEX "message_batches_createdAt_idx" ON "message_batches"("createdAt");
ALTER TABLE "message_batches" ADD CONSTRAINT "message_batches_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Batch numbers MSG-000001 …: not an accounting document, so not tied to a financial year or period lock.
CREATE SEQUENCE "message_batch_no_seq" AS BIGINT START 1;

-- ---------------------------------------------------------------------------- templates (§5)
ALTER TABLE "message_templates"
  ADD COLUMN "event"       "MessageEvent" NOT NULL,
  ADD COLUMN "updatedById" TEXT,
  ADD CONSTRAINT "message_templates_code_event" CHECK ("code" = "event"::text),
  ADD CONSTRAINT "message_templates_subject" CHECK (("channel" = 'EMAIL') = ("subject" IS NOT NULL) AND length("body") BETWEEN 1 AND 2000);
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_updatedById_fkey"
  FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Default templates (English), one per event and channel. Editable with messaging:EDIT; placeholders per event
-- are checked by the application (src/lib/messaging.ts).
INSERT INTO "message_templates" ("id", "code", "event", "channel", "subject", "body", "isActive", "updatedAt") VALUES
  ('tpl_low_stock_sms', 'LOW_STOCK', 'LOW_STOCK', 'SMS', NULL,
   'Low stock: {{product_code}} {{product_name}} is at {{qty}} {{unit}} (minimum {{min_stock}}). {{company}}', true, CURRENT_TIMESTAMP),
  ('tpl_low_stock_email', 'LOW_STOCK', 'LOW_STOCK', 'EMAIL', 'Low stock: {{product_code}} {{product_name}}',
   E'Stock of {{product_code}} {{product_name}} has fallen to {{qty}} {{unit}}, at or below its minimum of {{min_stock}} {{unit}}.\n\n{{company}}', true, CURRENT_TIMESTAMP),
  ('tpl_payment_sms', 'PAYMENT_RECEIVED', 'PAYMENT_RECEIVED', 'SMS', NULL,
   'Dear {{customer_name}}, we received {{amount}} on {{date}} (receipt {{receipt_no}}). Balance due: {{due}}. Thank you. {{company}}', true, CURRENT_TIMESTAMP),
  ('tpl_payment_email', 'PAYMENT_RECEIVED', 'PAYMENT_RECEIVED', 'EMAIL', 'Payment received: {{receipt_no}}',
   E'Dear {{customer_name}},\n\nWe received your payment of {{amount}} on {{date}} (money receipt {{receipt_no}}).\nYour balance due is now {{due}}.\n\nThank you,\n{{company}}', true, CURRENT_TIMESTAMP),
  ('tpl_due_reminder_sms', 'DUE_REMINDER', 'DUE_REMINDER', 'SMS', NULL,
   'Dear {{customer_name}}, your balance due is {{due}}; the oldest unpaid invoice is from {{oldest_due_date}} ({{overdue_days}} days). Please arrange payment. {{company}}', true, CURRENT_TIMESTAMP),
  ('tpl_due_reminder_email', 'DUE_REMINDER', 'DUE_REMINDER', 'EMAIL', 'Payment reminder from {{company}}',
   E'Dear {{customer_name}},\n\nYour balance due is {{due}}. The oldest unpaid invoice is dated {{oldest_due_date}} ({{overdue_days}} days ago).\nPlease arrange payment at your earliest convenience.\n\nThank you,\n{{company}}', true, CURRENT_TIMESTAMP);

-- ---------------------------------------------------------------------------- outbox and delivery log (§3.2, §4)
ALTER TABLE "sms_logs"
  ADD COLUMN "event"         "MessageEvent" NOT NULL,
  ADD COLUMN "dedupKey"      TEXT NOT NULL,
  ADD COLUMN "customerId"    TEXT,
  ADD COLUMN "userId"        TEXT,
  ADD COLUMN "batchId"       TEXT,
  ADD COLUMN "attemptLimit"  INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "claimedAt"     TIMESTAMP(3),
  ADD CONSTRAINT "sms_logs_recipient_kind" CHECK (
        ("event" = 'LOW_STOCK' AND "userId" IS NOT NULL AND "customerId" IS NULL AND "batchId" IS NULL)
     OR ("event" = 'PAYMENT_RECEIVED' AND "customerId" IS NOT NULL AND "userId" IS NULL AND "batchId" IS NULL)
     OR ("event" = 'DUE_REMINDER' AND "customerId" IS NOT NULL AND "userId" IS NULL AND "batchId" IS NOT NULL)),
  ADD CONSTRAINT "sms_logs_content" CHECK (
        length("recipient") BETWEEN 1 AND 254 AND length("body") BETWEEN 1 AND 4000
    AND ("channel" = 'EMAIL') = ("subject" IS NOT NULL) AND "templateCode" = "event"::text
    AND "dedupKey" LIKE "event"::text || ':%'),
  ADD CONSTRAINT "sms_logs_state" CHECK (
        "attempts" >= 0 AND "attempts" <= "attemptLimit" AND "attemptLimit" >= 5
    AND ("error" IS NULL OR length("error") <= 300)
    AND (("status" = 'SENT') = ("sentAt" IS NOT NULL))
    AND ("status" <> 'SENT' OR ("providerRef" IS NOT NULL AND "attempts" >= 1))
    AND ("status" <> 'FAILED' OR ("error" IS NOT NULL AND "attempts" >= 1))
    AND (("status" = 'SENDING') = ("claimedAt" IS NOT NULL)));
CREATE UNIQUE INDEX "sms_logs_dedupKey_key" ON "sms_logs"("dedupKey");
CREATE INDEX "sms_logs_status_nextAttemptAt_idx" ON "sms_logs"("status", "nextAttemptAt");
CREATE INDEX "sms_logs_customerId_event_channel_idx" ON "sms_logs"("customerId", "event", "channel");
CREATE INDEX "sms_logs_batchId_idx" ON "sms_logs"("batchId");
ALTER TABLE "sms_logs" ADD CONSTRAINT "sms_logs_customerId_fkey"
  FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sms_logs" ADD CONSTRAINT "sms_logs_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sms_logs" ADD CONSTRAINT "sms_logs_batchId_fkey"
  FOREIGN KEY ("batchId") REFERENCES "message_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------- guards
-- Messages are written only by the application (attested transaction, migration 20261219001100): the business
-- transaction queues them, the worker moves them on. What was queued — recipient, text, event, key — never changes,
-- and no message is deleted.
CREATE OR REPLACE FUNCTION dms_guard_message_log() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: messages are never deleted; the delivery log is kept' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT dms_app_attested() THEN
    RAISE EXCEPTION 'DMS_APP_ONLY: messages are written only by the application' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'QUEUED' OR NEW."attempts" <> 0 OR NEW."attemptLimit" <> 5 OR NEW."sentAt" IS NOT NULL
       OR NEW."providerRef" IS NOT NULL OR NEW."claimedAt" IS NOT NULL OR NEW."error" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_MESSAGE_INVALID: a message starts queued, with no attempt' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."channel" <> OLD."channel" OR NEW."recipient" <> OLD."recipient"
     OR NEW."subject" IS DISTINCT FROM OLD."subject" OR NEW."body" <> OLD."body"
     OR NEW."templateCode" IS DISTINCT FROM OLD."templateCode" OR NEW."entity" IS DISTINCT FROM OLD."entity"
     OR NEW."entityId" IS DISTINCT FROM OLD."entityId" OR NEW."event" <> OLD."event" OR NEW."dedupKey" <> OLD."dedupKey"
     OR NEW."customerId" IS DISTINCT FROM OLD."customerId" OR NEW."userId" IS DISTINCT FROM OLD."userId"
     OR NEW."batchId" IS DISTINCT FROM OLD."batchId" OR NEW."createdById" IS DISTINCT FROM OLD."createdById"
     OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a queued message keeps its recipient, text, event and key' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."attemptLimit" <> OLD."attemptLimit" AND NOT (OLD."status" = 'FAILED' AND NEW."status" = 'QUEUED') THEN
    RAISE EXCEPTION 'DMS_MESSAGE_INVALID: the attempt limit grows only when a failed message is queued again' USING ERRCODE = 'check_violation';
  END IF;
  -- QUEUED → SENDING: the worker claims it, one attempt more.
  IF OLD."status" = 'QUEUED' AND NEW."status" = 'SENDING' THEN
    IF NEW."attempts" <> OLD."attempts" + 1 OR NEW."sentAt" IS NOT NULL OR NEW."providerRef" IS NOT NULL THEN
      RAISE EXCEPTION 'DMS_MESSAGE_INVALID: claiming a message counts one attempt' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- SENDING → SENT / QUEUED (retry later, or reclaimed after a stopped worker) / FAILED.
  IF OLD."status" = 'SENDING' AND NEW."status" IN ('SENT', 'QUEUED', 'FAILED') THEN
    IF NEW."attempts" <> OLD."attempts" THEN
      RAISE EXCEPTION 'DMS_MESSAGE_INVALID: only a claim counts an attempt' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" <> 'SENT' AND (NEW."providerRef" IS NOT NULL OR NEW."sentAt" IS NOT NULL) THEN
      RAISE EXCEPTION 'DMS_MESSAGE_INVALID: an unsent message has no provider reference' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- FAILED → QUEUED: queued again by a user (OD-21); attempts kept, five more allowed.
  IF OLD."status" = 'FAILED' AND NEW."status" = 'QUEUED' THEN
    IF NEW."attempts" <> OLD."attempts" OR NEW."attemptLimit" <> OLD."attempts" + 5 OR NEW."error" IS DISTINCT FROM OLD."error" THEN
      RAISE EXCEPTION 'DMS_MESSAGE_INVALID: a failed message is queued again with its attempts kept and five more allowed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'DMS_MESSAGE_INVALID: a message moves queued → sending → sent, back to queued, or failed; a failed one may be queued again; a sent one never changes'
    USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "sms_logs_guard" BEFORE INSERT OR UPDATE OR DELETE ON "sms_logs"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_message_log();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "sms_logs" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();

-- Reminder batches are a record of what was queued: written once by the application, never changed or deleted.
CREATE OR REPLACE FUNCTION dms_guard_message_batch() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: reminder batches never change and are never deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT dms_app_attested() THEN
    RAISE EXCEPTION 'DMS_APP_ONLY: reminder batches are written only by the application' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "message_batches_guard" BEFORE INSERT OR UPDATE OR DELETE ON "message_batches"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_message_batch();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "message_batches" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();

-- Templates: one per event and channel, seeded above. Only their subject, text and on / off change, by the
-- application, with the editor recorded; none is added or deleted outside a migration.
CREATE OR REPLACE FUNCTION dms_guard_message_template() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: message templates are fixed per event and channel; edit their text instead' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT dms_app_attested() THEN
    RAISE EXCEPTION 'DMS_APP_ONLY: message templates are changed only by the application' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."code" <> OLD."code" OR NEW."event" <> OLD."event" OR NEW."channel" <> OLD."channel" THEN
    RAISE EXCEPTION 'DMS_IMMUTABLE: a template keeps its event and channel' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."updatedById" IS NULL THEN
    RAISE EXCEPTION 'DMS_MESSAGE_INVALID: a template change records its editor' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "message_templates_guard" BEFORE INSERT OR UPDATE OR DELETE ON "message_templates"
  FOR EACH ROW EXECUTE FUNCTION dms_guard_message_template();
CREATE TRIGGER "dms_no_truncate" BEFORE TRUNCATE ON "message_templates" FOR EACH STATEMENT EXECUTE FUNCTION dms_no_truncate();
