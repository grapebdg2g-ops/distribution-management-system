-- =============================================================================
-- Phase 4 (Accounting), migration A: enum values only.
-- PostgreSQL cannot use an enum value in the same transaction that adds it, so the values
-- are added here and used from the next migration on (docs/PHASE4_PLAN.md §7).
-- =============================================================================

-- CreateEnum
CREATE TYPE "VoucherStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'POSTED', 'REVERSED');

-- AlterEnum
ALTER TYPE "ApprovalType" ADD VALUE 'PERIOD_UNLOCK';
ALTER TYPE "ApprovalType" ADD VALUE 'YEAR_END_CLOSE';

-- AlterEnum
ALTER TYPE "JournalSource" ADD VALUE 'YEAR_END_CLOSE';
