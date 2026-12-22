import "server-only";
import { Prisma, type Db } from "../../db";
import { liveOn } from "../../posting/as-of";
import { dec } from "@/lib/money";

export interface SaleDue {
  id: string;
  invoiceNo: string;
  date: Date;
  customerId: string;
  grandTotal: string;
  paid: string;
  returned: string;
  due: string;
}

/**
 * Open amount of posted invoices, always derived (never stored):
 *   due = grand total − allocations of live collections − the part of returns credited to the customer's
 *   account. The refunded part moves money, not the invoice's due (a refund is only possible once the
 *   due is cleared: owner's rule, 16-12-2026). A due never goes below zero; any excess credit
 * stays on the customer's AR ledger as a credit balance (decision 4).
 * With `asOf` the figures are those of that day: later allocations, returns and reversals are not yet counted.
 */
export async function saleDues(db: Db, f: { saleIds?: string[]; customerId?: string; customerIds?: string[]; onlyOpen?: boolean; asOf?: string }) {
  const conds: Prisma.Sql[] = [liveOn("s", f.asOf)];
  if (f.saleIds) {
    if (!f.saleIds.length) return [];
    conds.push(Prisma.sql`s."id" = ANY(${f.saleIds}::text[])`);
  }
  if (f.customerId) conds.push(Prisma.sql`s."customerId" = ${f.customerId}`);
  if (f.customerIds) conds.push(Prisma.sql`s."customerId" = ANY(${f.customerIds}::text[])`);
  const allocated = f.asOf ? Prisma.sql`AND COALESCE(a."allocatedOn", p."date") <= ${f.asOf}::date` : Prisma.empty;
  const returned = f.asOf ? Prisma.sql`AND r."date" <= ${f.asOf}::date` : Prisma.empty;
  const rows = await db.$queryRaw<SaleDue[]>`
    SELECT * FROM (
      SELECT s."id", s."invoiceNo", s."date", s."customerId", s."grandTotal"::text AS "grandTotal",
        COALESCE(pa.paid, 0)::text AS paid, COALESCE(rt.ret, 0)::text AS returned,
        GREATEST(s."grandTotal" - COALESCE(pa.paid, 0) - COALESCE(rt.ret, 0), 0)::text AS due
      FROM "sales" s
      LEFT JOIN (SELECT a."saleId", SUM(a."amount") AS paid FROM "sales_payment_allocations" a
                 JOIN "sales_payments" p ON p."id" = a."paymentId" WHERE ${liveOn("p", f.asOf)} ${allocated} GROUP BY a."saleId") pa ON pa."saleId" = s."id"
      LEFT JOIN (SELECT r."saleId", SUM(r."total" - r."refundAmount" - r."roundOffAmount") AS ret FROM "sales_returns" r
                 WHERE r."status" = 'POSTED' ${returned} GROUP BY r."saleId") rt ON rt."saleId" = s."id"
      WHERE ${Prisma.join(conds, " AND ")}
    ) d
    ${f.onlyOpen ? Prisma.sql`WHERE d.due::numeric > 0` : Prisma.empty}
    ORDER BY d."date", d."invoiceNo"`;
  return rows;
}

/** Store the derived payment status (UNPAID / PARTIAL / PAID) on the given posted invoices. */
export async function refreshPaymentStatus(db: Db, saleIds: string[]) {
  for (const d of await saleDues(db, { saleIds })) {
    const due = dec(d.due);
    const status = due.lte(0) ? "PAID" : due.lt(dec(d.grandTotal)) ? "PARTIAL" : "UNPAID";
    await db.sale.update({ where: { id: d.id }, data: { paymentStatus: status } });
  }
}

export { ageBucket } from "@/lib/sales-calc";
