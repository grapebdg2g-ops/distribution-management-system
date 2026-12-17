-- Correction of migration 20261219000100 (forward-only; that migration is not edited).
-- "voucher_posting_link" tied "amount > 0" to POSTED / REVERSED in both directions, which refused a
-- draft that already carries its total. The intended rule: a posted or reversed voucher has a number,
-- a journal entry and a positive amount; a draft or pending voucher has no number and no entry, and
-- its amount (the total of its draft lines) may be zero or more ("voucher_amount_nonneg" still holds).
ALTER TABLE "transactions" DROP CONSTRAINT "voucher_posting_link";
ALTER TABLE "transactions" ADD CONSTRAINT "voucher_posting_link" CHECK (
  ("status" IN ('POSTED', 'REVERSED')) = ("journalEntryId" IS NOT NULL)
  AND ("status" IN ('POSTED', 'REVERSED')) = ("voucherNo" IS NOT NULL)
  AND ("status" NOT IN ('POSTED', 'REVERSED') OR "amount" > 0));
