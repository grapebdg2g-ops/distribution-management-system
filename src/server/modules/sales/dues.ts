import "server-only";
import { Prisma, type Db } from "../../db";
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
 *   due = grand total − allocations of live collections − returns credited to the customer's account.
 * Refunded returns move money, not the invoice's due. A due never goes below zero; any excess credit
 * stays on the customer's AR ledger as a credit balance (decision 4).
 */
export async function saleDues(db: Db, f: { saleIds?: string[]; customerId?: string; onlyOpen?: boolean; asOf?: string }) {
  const conds: Prisma.Sql[] = [Prisma.sql`s."status" = 'POSTED'`];
  if (f.saleIds) {
    if (!f.saleIds.length) return [];
    conds.push(Prisma.sql`s."id" = ANY(${f.saleIds}::text[])`);
  }
  if (f.customerId) conds.push(Prisma.sql`s."customerId" = ${f.customerId}`);
  if (f.asOf) conds.push(Prisma.sql`s."date" <= ${f.asOf}::date`);
  const rows = await db.$queryRaw<SaleDue[]>`
    SELECT * FROM (
      SELECT s."id", s."invoiceNo", s."date", s."customerId", s."grandTotal"::text AS "grandTotal",
        COALESCE(pa.paid, 0)::text AS paid, COALESCE(rt.ret, 0)::text AS returned,
        GREATEST(s."grandTotal" - COALESCE(pa.paid, 0) - COALESCE(rt.ret, 0), 0)::text AS due
      FROM "sales" s
      LEFT JOIN (SELECT a."saleId", SUM(a."amount") AS paid FROM "sales_payment_allocations" a
                 JOIN "sales_payments" p ON p."id" = a."paymentId" WHERE p."status" = 'POSTED' GROUP BY a."saleId") pa ON pa."saleId" = s."id"
      LEFT JOIN (SELECT r."saleId", SUM(r."total") AS ret FROM "sales_returns" r
                 WHERE r."status" = 'POSTED' AND r."refundAccountId" IS NULL GROUP BY r."saleId") rt ON rt."saleId" = s."id"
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

/** Ageing buckets by invoice date (0–30, 31–60, 61–90, 90+ days). */
export function ageBucket(invoiceDate: Date | string, asOf: string): "d0_30" | "d31_60" | "d61_90" | "d90p" {
  const d = typeof invoiceDate === "string" ? invoiceDate.slice(0, 10) : invoiceDate.toISOString().slice(0, 10);
  const days = Math.round((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86_400_000);
  if (days <= 30) return "d0_30";
  if (days <= 60) return "d31_60";
  if (days <= 90) return "d61_90";
  return "d90p";
}
