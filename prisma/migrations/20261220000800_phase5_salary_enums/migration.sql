-- =============================================================================
-- Phase 5 Step 6a (docs/PHASE5_STEP6_PLAN.md §4.5, §11): enum values only.
-- PostgreSQL cannot use an enum value in the transaction that adds it, so the values are added here and used
-- from migration 20261220000900 on. No existing row is changed.
-- =============================================================================

-- Above-threshold reversal requests of a posted salary sheet (P1) and of a salary payment (S10, P5, Q1, Q3).
ALTER TYPE "ApprovalType" ADD VALUE 'SALARY_SHEET_REVERSAL';
ALTER TYPE "ApprovalType" ADD VALUE 'SALARY_PAYMENT_REVERSAL';
