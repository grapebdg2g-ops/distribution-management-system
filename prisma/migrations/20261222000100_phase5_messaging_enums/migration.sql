-- =============================================================================
-- Phase 5 Step 7a (docs/PHASE5_STEP7_PLAN.md §3.1): enum values only.
-- PostgreSQL cannot use an enum value in the transaction that adds it, so the values are added here and used
-- from migration 20261222000200 on. No existing row is changed.
-- =============================================================================

-- The three Phase 5 messaging events (P5-Q16).
CREATE TYPE "MessageEvent" AS ENUM ('LOW_STOCK', 'PAYMENT_RECEIVED', 'DUE_REMINDER');

-- A message claimed by the worker (P5-Q17): QUEUED → SENDING → SENT / QUEUED (retry) / FAILED.
ALTER TYPE "MessageStatus" ADD VALUE 'SENDING' AFTER 'QUEUED';
