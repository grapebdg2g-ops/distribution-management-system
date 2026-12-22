import "server-only";
import { prisma, Prisma } from "../../db";
import { dec, moneyStr, qtyStr } from "@/lib/money";
import type { ReportRow, ReportTable } from "../../reports/types";
import { reportRange, type ReportQuery } from "./filters";
import { byName, col, period, totalRow } from "./table";

/** Purchases by supplier or product (plan §4): the supplier's charge for the goods, less returns on their own date. */
export async function purchasesReport(group: "supplier" | "product", title: string, q: ReportQuery): Promise<ReportTable> {
  const range = reportRange(q);
  const w: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (q.supplierId) w.push(Prisma.sql`l."supplierId" = ${q.supplierId}`);
  if (q.categoryId) w.push(Prisma.sql`p."categoryId" = ${q.categoryId}`);
  const [id, code, name, unit] = group === "supplier"
    ? [Prisma.sql`s."id"`, Prisma.sql`s."code"`, Prisma.sql`s."companyName"`, Prisma.sql`NULL::text`]
    : [Prisma.sql`p."id"`, Prisma.sql`p."code"`, Prisma.sql`p."name"`, Prisma.sql`u."shortName"`];
  const raw = await prisma.$queryRaw<{ code: string; name: string; unit: string | null; documents: string; bought: string; returnedQty: string; purchases: string; returns: string }[]>`
    WITH l AS (
      SELECT i."productId", d."supplierId", d."id" AS "purchaseId", i."qty" AS bought, 0::numeric AS "returnedQty", i."netValue" AS purchases, 0::numeric AS returns
      FROM "purchase_items" i JOIN "purchases" d ON d."id" = i."purchaseId"
      WHERE d."status" = 'POSTED' AND d."date" BETWEEN ${range.from}::date AND ${range.to}::date
      UNION ALL
      SELECT i."productId", d."supplierId", NULL, 0, i."qty", 0, i."lineTotal"
      FROM "purchase_return_items" i JOIN "purchase_returns" d ON d."id" = i."returnId"
      WHERE d."status" = 'POSTED' AND d."date" BETWEEN ${range.from}::date AND ${range.to}::date
    )
    SELECT ${id} AS "id", ${code} AS "code", ${name} AS "name", ${unit} AS "unit", COUNT(DISTINCT l."purchaseId")::text AS documents,
      SUM(l.bought)::text AS bought, SUM(l."returnedQty")::text AS "returnedQty", SUM(l.purchases)::text AS purchases, SUM(l.returns)::text AS returns
    FROM l JOIN "products" p ON p."id" = l."productId" JOIN "units" u ON u."id" = p."unitId" JOIN "suppliers" s ON s."id" = l."supplierId"
    WHERE ${Prisma.join(w, " AND ")} GROUP BY 1, 2, 3, 4`;
  const rows: ReportRow[] = raw.map((r) => ({
    code: r.code, name: r.name, unit: r.unit, documents: r.documents, bought: qtyStr(r.bought), returnedQty: qtyStr(r.returnedQty), netQty: qtyStr(dec(r.bought).minus(dec(r.returnedQty))),
    purchases: moneyStr(r.purchases), returns: moneyStr(r.returns), net: moneyStr(dec(r.purchases).minus(dec(r.returns))),
  }));
  rows.sort((a, b) => dec(b.net!).cmp(dec(a.net!)) || byName(a, b));
  const columns = [
    col("code", "Code"), col("name", group === "supplier" ? "Supplier" : "Product"),
    ...(group === "supplier" ? [col("documents", "Purchases", "qty")] : [col("unit", "Unit"), col("bought", "Qty bought", "qty"), col("returnedQty", "Qty returned", "qty"), col("netQty", "Net qty", "qty")]),
    col("purchases", "Purchases (৳)", "money"), col("returns", "Returns (৳)", "money"), col("net", "Net purchases (৳)", "money"),
  ];
  return {
    title, columns, rows, totals: totalRow(rows, columns, ["documents"]), filters: [["Period", period(range)]],
    notes: [
      "Posted purchases and returns only. The value is what the supplier charged for the goods, after discounts and without extra costs such as transport.",
      "A return counts on its own date, at the credit the supplier gave.",
      ...(q.categoryId ? ["Category is the product's today."] : []),
    ],
    fileName: `purchases-by-${group}-${range.from}-to-${range.to}`,
  };
}
