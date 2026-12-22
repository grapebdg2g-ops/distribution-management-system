import "server-only";
import { prisma, Prisma } from "../../db";
import { D, costStr, dec, moneyStr, qtyStr } from "@/lib/money";
import { dbDateToISO, formatDate, isoToDbDate, todayISO } from "@/lib/dates";
import type { ReportRow, ReportTable } from "../../reports/types";
import { allStock } from "../stock/service";
import { reportDay, reportRange, type ReportQuery } from "./filters";
import { col, period, totalRow } from "./table";

/** Stock reports (plan §4), all from the stock movements; quantities have no total because units differ. */
export const SLOW_DAYS = 90; // OD-30

const productWhere = (q: ReportQuery) => Prisma.join([
  Prisma.sql`TRUE`, ...(q.categoryId ? [Prisma.sql`p."categoryId" = ${q.categoryId}`] : []), ...(q.brandId ? [Prisma.sql`p."brandId" = ${q.brandId}`] : []),
], " AND ");

export async function stockSummary(title: string, q: ReportQuery): Promise<ReportTable> {
  const asOf = reportDay(q);
  const s = await allStock({ page: 1, pageSize: 1, dir: "asc", asOf, state: "moved", categoryId: q.categoryId, brandId: q.brandId });
  const rows: ReportRow[] = s.rows.map((r) => ({ code: r.code, name: r.name, category: r.category, brand: r.brand, unit: r.unit, qty: qtyStr(r.qty), avgCost: costStr(r.avgCost), value: moneyStr(r.value) }));
  const columns = [col("code", "Code"), col("name", "Product"), col("category", "Category"), col("brand", "Brand"), col("unit", "Unit"), col("qty", "On hand", "qty"), col("avgCost", "Average cost (৳)", "cost"), col("value", "Value (৳)", "money")];
  return {
    title, columns, rows, totals: totalRow(rows, columns), filters: [["As at", formatDate(asOf)]],
    notes: ["Products that have ever been in stock by that day. The total value is the Inventory account's balance when no category or brand is chosen."],
    fileName: `stock-summary-${asOf}`,
  };
}

/** Column of each movement type; "in" types add to stock, "out" types take from it. */
const MOVES = [
  ["OPENING", "Opening entry", 1], ["PURCHASE", "Purchased", 1], ["SALES_RETURN", "Sales returns", 1], ["ADJUSTMENT_IN", "Adjusted in", 1], ["COUNT_GAIN", "Count gain", 1], ["TRANSFER_IN", "Transfer in", 1],
  ["SALE", "Sold", -1], ["PURCHASE_RETURN", "Purchase returns", -1], ["ADJUSTMENT_OUT", "Adjusted out", -1], ["DAMAGE", "Damaged", -1], ["COUNT_LOSS", "Count loss", -1], ["TRANSFER_OUT", "Transfer out", -1],
] as const;

export async function stockMovementSummary(title: string, q: ReportQuery): Promise<ReportTable> {
  const range = reportRange(q);
  const raw = await prisma.$queryRaw<{ id: string; code: string; name: string; unit: string; kind: string; qty: string; value: string }[]>`
    SELECT p."id", p."code", p."name", u."shortName" AS unit, CASE WHEN m."movementDate" < ${range.from}::date THEN 'START' ELSE m."type"::text END AS kind,
      SUM(m."qty")::text AS qty, SUM(m."totalCost")::text AS value
    FROM "stock_movements" m JOIN "products" p ON p."id" = m."productId" JOIN "units" u ON u."id" = p."unitId"
    WHERE m."movementDate" <= ${range.to}::date AND ${productWhere(q)}
    GROUP BY 1, 2, 3, 4, 5 ORDER BY p."name", p."id"`;
  const used = MOVES.filter(([k]) => raw.some((r) => r.kind === k));
  const rows = [...Map.groupBy(raw, (r) => r.id).values()].map((list): ReportRow => {
    const qty = (kind: string) => dec(list.find((x) => x.kind === kind)?.qty ?? "0");
    const all = (k: "qty" | "value") => list.reduce((a, x) => a.plus(dec(x[k])), new D(0));
    return {
      code: list[0].code, name: list[0].name, unit: list[0].unit, start: qtyStr(qty("START")),
      ...Object.fromEntries(used.map(([k, , sign]) => [k, qtyStr(qty(k).times(sign))])), end: qtyStr(all("qty")), value: moneyStr(all("value")),
    };
  }).filter((r) => ["start", "end", ...used.map(([k]) => k)].some((k) => !dec(r[k]!).isZero()));
  const columns = [col("code", "Code"), col("name", "Product"), col("unit", "Unit"), col("start", "At start", "qty"), ...used.map(([k, label]) => col(k, label, "qty")), col("end", "At end", "qty"), col("value", "Value at end (৳)", "money")];
  return {
    title, columns, rows, totals: totalRow(rows, columns), filters: [["Period", period(range)]],
    notes: [
      "At start + in − out = at end. Kinds of movement with nothing in the period have no column.",
      "A reversed invoice or purchase stays in its column; its reversal shows under Adjusted in or Adjusted out, as in the movements ledger.",
    ],
    fileName: `stock-movements-${range.from}-to-${range.to}`,
  };
}

export async function slowStock(title: string, q: ReportQuery): Promise<ReportTable> {
  const today = todayISO();
  const days = q.days ?? SLOW_DAYS;
  const raw = await prisma.$queryRaw<{ code: string; name: string; category: string; unit: string; qty: string; value: string; lastIn: Date | null; lastSale: Date | null }[]>`
    SELECT p."code", p."name", pc."name" AS category, u."shortName" AS unit, st.qty::text AS qty, st.value::text AS value, st."lastIn", sl."lastSale"
    FROM (SELECT m."productId", SUM(m."qty") AS qty, SUM(m."totalCost") AS value, MAX(m."movementDate") FILTER (WHERE m."type" IN ('OPENING', 'PURCHASE')) AS "lastIn"
          FROM "stock_movements" m GROUP BY 1 HAVING SUM(m."qty") > 0) st
    JOIN "products" p ON p."id" = st."productId" JOIN "product_categories" pc ON pc."id" = p."categoryId" JOIN "units" u ON u."id" = p."unitId"
    LEFT JOIN (SELECT i."productId", MAX(s."date") AS "lastSale" FROM "sale_items" i JOIN "sales" s ON s."id" = i."saleId" WHERE s."status" = 'POSTED' GROUP BY 1) sl ON sl."productId" = p."id"
    WHERE (sl."lastSale" IS NULL OR sl."lastSale" <= ${today}::date - ${days}::int) AND ${productWhere(q)}
    ORDER BY st.value DESC, p."name", p."code"`;
  const since = (d: Date) => String(Math.round((isoToDbDate(today).getTime() - d.getTime()) / 86_400_000));
  const day = (d: Date | null) => (d ? formatDate(dbDateToISO(d)) : null);
  const rows: ReportRow[] = raw.map((r) => ({
    code: r.code, name: r.name, category: r.category, unit: r.unit, state: r.lastSale ? "Slow" : "Never sold", lastIn: day(r.lastIn), lastSale: day(r.lastSale),
    days: r.lastSale ? since(r.lastSale) : null, qty: qtyStr(r.qty), value: moneyStr(r.value),
  }));
  const columns = [col("code", "Code"), col("name", "Product"), col("category", "Category"), col("unit", "Unit"), col("state", "Kind"), col("lastIn", "Last received"), col("lastSale", "Last sold"), col("days", "Days since sale", "qty"), col("qty", "On hand", "qty"), col("value", "Value (৳)", "money")];
  return {
    title, columns, rows, totals: totalRow(rows, columns), filters: [["As at", formatDate(today)], ["No sale in the last", `${days} days`]],
    notes: [`Slow: in stock and not sold in the last ${days} days. Never sold (non-moving): in stock with no posted sale at all, however recently it was received.`],
    fileName: `slow-stock-${today}`,
  };
}

export async function reorderList(title: string, q: ReportQuery): Promise<ReportTable> {
  const today = todayISO();
  const raw = await prisma.$queryRaw<{ code: string; name: string; category: string; brand: string | null; unit: string; qty: string; min: string }[]>`
    SELECT p."code", p."name", pc."name" AS category, b."name" AS brand, u."shortName" AS unit, COALESCE(i.qty, 0)::text AS qty, p."minStock"::text AS min
    FROM "products" p JOIN "product_categories" pc ON pc."id" = p."categoryId" JOIN "units" u ON u."id" = p."unitId" LEFT JOIN "brands" b ON b."id" = p."brandId"
    LEFT JOIN (SELECT "productId", SUM("qtyOnHand") AS qty FROM "inventory" GROUP BY 1) i ON i."productId" = p."id"
    WHERE p."status" = 'ACTIVE' AND p."minStock" > 0 AND COALESCE(i.qty, 0) <= p."minStock" AND ${productWhere(q)}
    ORDER BY COALESCE(i.qty, 0) / p."minStock", p."name", p."code"`;
  const rows: ReportRow[] = raw.map((r) => ({ code: r.code, name: r.name, category: r.category, brand: r.brand, unit: r.unit, qty: qtyStr(r.qty), min: qtyStr(r.min), short: qtyStr(dec(r.min).minus(dec(r.qty))) }));
  return {
    title, rows, totals: null, filters: [["As at", formatDate(today)]],
    columns: [col("code", "Code"), col("name", "Product"), col("category", "Category"), col("brand", "Brand"), col("unit", "Unit"), col("qty", "On hand", "qty"), col("min", "Minimum", "qty"), col("short", "Below minimum by", "qty")],
    notes: ["Active products at or below their minimum stock, as in the low-stock alerts; the emptiest first. Products without a minimum are not listed."],
    fileName: `reorder-list-${today}`,
  };
}
