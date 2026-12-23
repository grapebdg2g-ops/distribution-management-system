-- =============================================================================
-- Phase 5 Step 10a (owner decision OD-36, docs/PHASE5_STEP10A_PLAN.md §4): enum value only.
-- PostgreSQL cannot use an enum value in the transaction that adds it, so the value is added here and used
-- from migration 20261222000600 on. No existing row is changed.
-- =============================================================================

-- Above-threshold reversal request of a commission payment (OD-36, OD-38).
ALTER TYPE "ApprovalType" ADD VALUE 'COMMISSION_PAYMENT_REVERSAL';
