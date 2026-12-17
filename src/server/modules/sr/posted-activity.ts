import "server-only";
import type { Db } from "../../db";

/**
 * Phase 5 shared query layer for commission (Step 4, M3) and target achievement (Step 5, M4): the one place that reads
 * posted sales activity per invoice rep (docs/PHASE5_PLAN.md §4 M3 "shared definitions"; docs/PHASE5_STEP5_PLAN.md §9).
 *
 *  - Invoice's rep: `sales.salesRepId`, stamped at posting (B6). Posted invoice: it has a posting journal (POSTED or REVERSED).
 *  - Allocation date: `COALESCE(allocatedOn, payment date)` (G8). A reversed collection keeps its allocations; the
 *    reversal counts on the reversal journal's date (`reversedOn`).
 *  - Returns: posted returns, on their own date, with their cash refund (G2).
 *
 * `postedAllocations` and `postedReturns` are the Step 4 commission queries moved here unchanged (T13): commission
 * results must stay identical, so their SQL text and output never change for the sake of targets.
 */

export type AllocationRow = { paymentId: string; saleId: string; amount: string; date: Date; reversedOn: Date | null };
export type ReturnRow = { id: string; saleId: string; total: string; refund: string; date: Date };
export type InvoiceRow = { id: string; invoiceNo: string; date: Date; goods: string; reversedOn: Date | null };

/** Every allocation to the rep's posted invoices dated up to `periodEnd`, with the date its collection was reversed, if it was. */
export function postedAllocations(db: Db, repId: string, periodEnd: string) {
  return db.$queryRaw<AllocationRow[]>`
    SELECT a."paymentId", a."saleId", a."amount"::text AS amount, COALESCE(a."allocatedOn", p."date") AS date,
           (SELECT r."date" FROM "journal_entries" r WHERE r."reversalOfId" = p."journalEntryId") AS "reversedOn"
      FROM "sales_payment_allocations" a
      JOIN "sales_payments" p ON p."id" = a."paymentId"
      JOIN "sales" s ON s."id" = a."saleId"
     WHERE s."salesRepId" = ${repId} AND s."journalEntryId" IS NOT NULL
       AND COALESCE(a."allocatedOn", p."date") <= ${periodEnd}::date`;
}

/** Every posted return on the rep's posted invoices dated up to `periodEnd`, with its total and cash refund. */
export function postedReturns(db: Db, repId: string, periodEnd: string) {
  return db.$queryRaw<ReturnRow[]>`
    SELECT r."id", r."saleId", r."total"::text AS total, r."refundAmount"::text AS refund, r."date"
      FROM "sales_returns" r JOIN "sales" s ON s."id" = r."saleId"
     WHERE s."salesRepId" = ${repId} AND s."journalEntryId" IS NOT NULL AND r."status" = 'POSTED' AND r."date" <= ${periodEnd}::date`;
}

/**
 * The rep's posted invoices (POSTED or REVERSED) dated, or reversed, between `from` and `to`: goods value after
 * discounts (`subtotal − invoiceDiscount`, the commission N; Step 5 T1) and the reversal journal's date (T2).
 */
export function postedInvoices(db: Db, repId: string, from: string, to: string) {
  return db.$queryRaw<InvoiceRow[]>`
    SELECT x.* FROM (
      SELECT s."id", s."invoiceNo", s."date", (s."subtotal" - s."invoiceDiscount")::text AS goods,
             (SELECT r."date" FROM "journal_entries" r WHERE r."reversalOfId" = s."journalEntryId") AS "reversedOn"
        FROM "sales" s
       WHERE s."salesRepId" = ${repId} AND s."journalEntryId" IS NOT NULL) x
     WHERE x."date" BETWEEN ${from}::date AND ${to}::date OR x."reversedOn" BETWEEN ${from}::date AND ${to}::date`;
}
