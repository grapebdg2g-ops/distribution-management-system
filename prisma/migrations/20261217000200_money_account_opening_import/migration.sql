-- Phase 2 approval items (15-12-2026): cash & bank opening balances are imported from Excel/CSV and
-- posted only after a second person approves them.
ALTER TYPE "ImportType" ADD VALUE 'MONEY_ACCOUNT_OPENING_BALANCES';
ALTER TYPE "ApprovalType" ADD VALUE 'OPENING_BALANCE_IMPORT';

-- Back-dated stock entries are now refused outright (Option A), so a pending request for one can never
-- lead to a posting: close those requests. Their documents stay as drafts and can be posted with today's date.
UPDATE "approval_requests"
SET "status" = 'CANCELLED', "decisionNote" = 'Back-dated stock entries are no longer allowed; post the document with today''s date'
WHERE "type" = 'BACKDATED_STOCK' AND "status" = 'PENDING';
