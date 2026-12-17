-- =============================================================================
-- Phase 5 (Business operations), migration A: enum values only.
-- PostgreSQL cannot use an enum value in the same transaction that adds it, so the values are added
-- here and used from the next migration on (docs/PHASE5_PLAN.md §5). No existing row is changed.
-- =============================================================================

-- Approvals (P5-Q8, B3, C3, D2, E1, F1; salary sheets P5-Q18, B2).
ALTER TYPE "ApprovalType" ADD VALUE 'COMMISSION_STATEMENT';
ALTER TYPE "ApprovalType" ADD VALUE 'SR_SHORTAGE_WRITE_OFF';
ALTER TYPE "ApprovalType" ADD VALUE 'COMMISSION_OFFSET';
ALTER TYPE "ApprovalType" ADD VALUE 'SR_DEPOSIT_REVERSAL';
ALTER TYPE "ApprovalType" ADD VALUE 'FIELD_COLLECTION_REVERSAL';
ALTER TYPE "ApprovalType" ADD VALUE 'SALARY_SHEET';

-- Journal sources of the Phase 5 documents ('COMMISSION' already exists since Phase 1).
ALTER TYPE "JournalSource" ADD VALUE 'SR_COLLECTION';
ALTER TYPE "JournalSource" ADD VALUE 'SR_DEPOSIT';
ALTER TYPE "JournalSource" ADD VALUE 'SR_WRITE_OFF';
ALTER TYPE "JournalSource" ADD VALUE 'COMMISSION_OFFSET';
ALTER TYPE "JournalSource" ADD VALUE 'COMMISSION_PAYMENT';
ALTER TYPE "JournalSource" ADD VALUE 'SALARY';
ALTER TYPE "JournalSource" ADD VALUE 'SALARY_PAYMENT';
