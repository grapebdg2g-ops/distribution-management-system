-- Phase 2 final review: freeze the landed-cost allocation basis on each posted purchase,
-- so a purchase stays auditable after the global setting changes.

-- CreateEnum
CREATE TYPE "CostAllocationBasis" AS ENUM ('BY_VALUE', 'BY_QUANTITY');

-- AlterTable
ALTER TABLE "purchases" ADD COLUMN "costAllocation" "CostAllocationBasis";

-- Purchases posted before this migration keep NULL ("not recorded"): their basis is not known for
-- certain, and back-filling it from today's setting would put invented data into the audit trail.
