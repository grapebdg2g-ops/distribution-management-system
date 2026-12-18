-- =============================================================================
-- Phase 5 Step 3R (owner decision R1, docs/PHASE5_PLAN.md §1.4c, §18): enum values only.
-- PostgreSQL cannot use an enum value in the transaction that adds it, so the values are added here and used
-- from migration 20261220000500 on. No existing row is changed.
-- =============================================================================

-- Above-threshold reversal requests of a posted shortage write-off / commission offset (R1 (4), (6)).
ALTER TYPE "ApprovalType" ADD VALUE 'SR_WRITE_OFF_REVERSAL';
ALTER TYPE "ApprovalType" ADD VALUE 'COMMISSION_OFFSET_REVERSAL';
