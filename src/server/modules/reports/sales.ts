import "server-only";
import { prisma, Prisma } from "../../db";
import { dec, moneyStr, qtyStr } from "@/lib/money";
import type { ReportColumn, ReportRow, ReportTable } from "../../reports/types";
import { period, sumOf } from "./table";
import { comparisonRange, reportRange, type ReportQuery } from "./filters";

/**
 * Net sales grouped seven ways (docs/PHASE5_STEP8_PLAN.md §4). Net sales = line total − the line's share of the invoice
 * discount, without VAT, delivery charge and round-off (as the Phase 3 gross profit register). A return counts on its
 * own date (OD-27) under its invoice's SR/DSR and channel. Area, category and brand are today's (OD-28).
 */
export type SalesGroup = "product" | "category" | "brand" | "customer" | "rep" | "area" | "channel";

const NONE = { brand: "No brand", rep: "No SR / DSR", area: "No area" } as const;
const DIM: Record<SalesGroup, { heading: string; code: Prisma.Sql | null; key: Prisma.Sql; name: Prisma.Sql }> = {
  product: { heading: "Product", key: Prisma.sql`p."id"`, code: Prisma.sql`p."code"`, name: Prisma.sql`p."name"` },
  category: { heading: "Category", key: Prisma.sql`pc."id"`, code: null, name: Prisma.sql`pc."name"` },
  brand: { heading: "Brand", key: Prisma.sql`COALESCE(b."id", '')`, code: null, name: Prisma.sql`COALESCE(b."name", ${NONE.brand})` },
  customer: { heading: "Customer", key: Prisma.sql`c."id"`, code: Prisma.sql`c."code"`, name: Prisma.sql`c."name"` },
  rep: { heading: "SR / DSR", key: Prisma.sql`COALESCE(r."id", '')`, code: Prisma.sql`COALESCE(r."code", '')`, name: Prisma.sql`COALESCE(e."name", ${NONE.rep})` },
  area: { heading: "Area", key: Prisma.sql`COALESCE(a."id", '')`, code: null, name: Prisma.sql`COALESCE(a."name", ${NONE.area})` },
  channel: { heading: "Channel", key: Prisma.sql`l."channel"`, code: null, name: Prisma.sql`INITCAP(l."channel")` },
};

type Raw = { key: string; code: string | null; name: string; unit: string | null; sold: string; returnedQty: string; sales: string; returns: string; cost: string; costBack: string };

/** Cost of a line from its own stock movement (the ledger's figure), so that profit agrees with the books. */
const movedCost = (source: "SALE" | "SALES_RETURN", doc: Prisma.Sql) => Prisma.sql`COALESCE((SELECT ABS(SUM(m."totalCost")) FROM "stock_movements" m WHERE m."sourceType" = ${source} AND m."sourceId" = ${doc} AND m."sourceLineId" = i."id"), 0)`;

async function grouped(group: SalesGroup, range: { from: string; to: string }, q: ReportQuery, withCost = false): Promise<Raw[]> {
  const dim = DIM[group];
  const w: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (q.channel) w.push(Prisma.sql`l."channel" = ${q.channel}`);
  if (q.repId) w.push(Prisma.sql`l."repId" = ${q.repId}`);
  if (q.areaId) w.push(Prisma.sql`c."areaId" = ${q.areaId}`);
  if (q.categoryId) w.push(Prisma.sql`p."categoryId" = ${q.categoryId}`);
  if (q.brandId) w.push(Prisma.sql`p."brandId" = ${q.brandId}`);
  return prisma.$queryRaw<Raw[]>`
    WITH l AS (
      SELECT i."productId", s."customerId", s."salesRepId" AS "repId", s."channel"::text AS "channel",
        i."qty" AS sold, 0::numeric AS "returnedQty", i."lineTotal" - i."invoiceDiscountShare" AS sales, 0::numeric AS returns,
        ${withCost ? movedCost("SALE", Prisma.sql`s."id"`) : Prisma.sql`0::numeric`} AS cost, 0::numeric AS "costBack"
      FROM "sale_items" i JOIN "sales" s ON s."id" = i."saleId"
      WHERE s."status" = 'POSTED' AND s."date" BETWEEN ${range.from}::date AND ${range.to}::date
      UNION ALL
      SELECT i."productId", t."customerId", s."salesRepId", s."channel"::text, 0, i."qty", 0, i."lineTotal", 0, ${withCost ? movedCost("SALES_RETURN", Prisma.sql`t."id"`) : Prisma.sql`0::numeric`}
      FROM "sales_return_items" i JOIN "sales_returns" t ON t."id" = i."returnId" JOIN "sales" s ON s."id" = t."saleId"
      WHERE t."status" = 'POSTED' AND t."date" BETWEEN ${range.from}::date AND ${range.to}::date
    )
    SELECT ${dim.key} AS "key", ${dim.code ?? Prisma.sql`NULL::text`} AS "code", ${dim.name} AS "name", ${group === "product" ? Prisma.sql`u."shortName"` : Prisma.sql`NULL::text`} AS "unit",
      SUM(l.sold)::text AS sold, SUM(l."returnedQty")::text AS "returnedQty", SUM(l.sales)::text AS sales, SUM(l.returns)::text AS returns, SUM(l.cost)::text AS cost, SUM(l."costBack")::text AS "costBack"
    FROM l
    JOIN "products" p ON p."id" = l."productId" JOIN "product_categories" pc ON pc."id" = p."categoryId" JOIN "units" u ON u."id" = p."unitId"
    LEFT JOIN "brands" b ON b."id" = p."brandId"
    JOIN "customers" c ON c."id" = l."customerId" LEFT JOIN "areas" a ON a."id" = c."areaId"
    LEFT JOIN "sales_representatives" r ON r."id" = l."repId" LEFT JOIN "employees" e ON e."id" = r."employeeId"
    WHERE ${Prisma.join(w, " AND ")}
    GROUP BY 1, 2, 3, 4`;
}

/** Change in % of the earlier figure; none when there is no earlier figure. */
const percent = (now: string, before: string) => (dec(before).isZero() ? null : dec(now).minus(dec(before)).div(dec(before).abs()).times(100).toFixed(1));

export async function salesReport(group: SalesGroup, title: string, q: ReportQuery): Promise<Omit<ReportTable, "filters"> & { filters: [string, string][] }> {
  const range = reportRange(q);
  const earlier = q.compare ? comparisonRange(range, q.compare) : null;
  const [now, before] = await Promise.all([grouped(group, range, q), earlier ? grouped(group, earlier, q) : Promise.resolve([] as Raw[])]);
  const net = (r: Raw | undefined) => (r ? moneyStr(dec(r.sales).minus(dec(r.returns))) : "0.00");
  const nowBy = new Map(now.map((r) => [r.key, r]));
  const beforeBy = new Map(before.map((r) => [r.key, r]));
  const rows: ReportRow[] = [...now, ...before.filter((r) => !nowBy.has(r.key))].map((base) => {
    const r = nowBy.get(base.key);
    const n = net(r);
    const e = net(beforeBy.get(base.key));
    return {
      code: base.code, name: base.name, unit: base.unit,
      sold: qtyStr(r?.sold ?? "0"), returnedQty: qtyStr(r?.returnedQty ?? "0"), netQty: qtyStr(dec(r?.sold ?? "0").minus(dec(r?.returnedQty ?? "0"))),
      sales: moneyStr(r?.sales ?? "0"), returns: moneyStr(r?.returns ?? "0"), net: n,
      ...(earlier ? { before: e, change: moneyStr(dec(n).minus(dec(e))), changePct: percent(n, e) } : {}),
    };
  });
  rows.sort((a, b) => dec(b.net!).cmp(dec(a.net!)) || a.name!.localeCompare(b.name!) || (a.code ?? "").localeCompare(b.code ?? ""));

  const sum = (k: string) => sumOf(rows, k);
  const totals: ReportRow = { [DIM[group].code ? "code" : "name"]: "Total", sales: sum("sales"), returns: sum("returns"), net: sum("net") };
  if (earlier) Object.assign(totals, { before: sum("before"), change: sum("change"), changePct: percent(totals.net!, sum("before")) });

  const columns: ReportColumn[] = [
    ...(DIM[group].code ? [{ key: "code", label: "Code", type: "text" } as const] : []),
    { key: "name", label: DIM[group].heading, type: "text" },
    ...(group === "product" ? [{ key: "unit", label: "Unit", type: "text" }, { key: "sold", label: "Qty sold", type: "qty" }, { key: "returnedQty", label: "Qty returned", type: "qty" }, { key: "netQty", label: "Net qty", type: "qty" }] as const : []),
    { key: "sales", label: "Sales (৳)", type: "money" }, { key: "returns", label: "Returns (৳)", type: "money" }, { key: "net", label: "Net sales (৳)", type: "money" },
    ...(earlier ? [{ key: "before", label: "Earlier net (৳)", type: "money" }, { key: "change", label: "Change (৳)", type: "money" }, { key: "changePct", label: "Change %", type: "percent" }] as const : []),
  ];
  const notes = [
    "Posted invoices and returns only. Net sales are after item and invoice discounts, without VAT, delivery charge and round-off.",
    "A return counts on its own date, as in Profit & Loss. The Sales registers' gross profit takes it back from its invoice instead, so the two can differ.",
    ...(group === "area" || q.areaId ? ["Area is the customer's area today: moving a customer also moves its past sales here."] : []),
    ...(group === "category" || group === "brand" || q.categoryId || q.brandId ? ["Category and brand are the product's today."] : []),
  ];
  return {
    title, columns, rows, totals, notes,
    filters: [["Period", period(range)], ...(earlier ? [["Compared with", period(earlier)] as [string, string]] : [])],
    fileName: `sales-by-${group}-${range.from}-to-${range.to}`,
  };
}

const PROFIT_NOTES = [
  "Gross profit = net sales − cost of goods sold + cost of returned goods put back in stock. Goods returned damaged stay a cost.",
  "Posted invoices and returns only, without VAT, delivery charge and round-off. Cost is the average cost at the time of the sale.",
  "A return counts on its own date, as in Profit & Loss. The Sales registers' gross profit takes it back from its invoice instead, so the two can differ. Stock losses and damage found in the warehouse are in Profit & Loss only.",
];

/** Gross profit (plan §4 "Profit"): the same lines as the sales reports, with the cost of their stock movements. */
export async function profitReport(group: SalesGroup, title: string, q: ReportQuery): Promise<ReportTable> {
  const range = reportRange(q);
  const margin = (profit: string, net: string) => (dec(net).gt(0) ? dec(profit).div(dec(net)).times(100).toFixed(1) : null);
  const rows: ReportRow[] = (await grouped(group, range, q, true)).map((r) => {
    const net = moneyStr(dec(r.sales).minus(dec(r.returns)));
    const cost = moneyStr(dec(r.cost).minus(dec(r.costBack)));
    const profit = moneyStr(dec(net).minus(dec(cost)));
    return { code: r.code, name: r.name, sales: moneyStr(r.sales), returns: moneyStr(r.returns), net, cost, profit, margin: margin(profit, net) };
  });
  rows.sort((a, b) => dec(b.profit!).cmp(dec(a.profit!)) || a.name!.localeCompare(b.name!) || (a.code ?? "").localeCompare(b.code ?? ""));
  const totals: ReportRow = { [DIM[group].code ? "code" : "name"]: "Total", ...Object.fromEntries(["sales", "returns", "net", "cost", "profit"].map((k) => [k, sumOf(rows, k)])) };
  totals.margin = margin(totals.profit!, totals.net!);
  return {
    title, rows, totals,
    columns: [
      ...(DIM[group].code ? [{ key: "code", label: "Code", type: "text" } as const] : []), { key: "name", label: DIM[group].heading, type: "text" },
      { key: "sales", label: "Sales (৳)", type: "money" }, { key: "returns", label: "Returns (৳)", type: "money" }, { key: "net", label: "Net sales (৳)", type: "money" },
      { key: "cost", label: "Cost (৳)", type: "money" }, { key: "profit", label: "Gross profit (৳)", type: "money" }, { key: "margin", label: "Margin %", type: "percent" },
    ],
    notes: [...PROFIT_NOTES, ...(group === "category" ? ["Category is the product's today."] : [])],
    filters: [["Period", period(range)]], fileName: `gross-profit-by-${group}-${range.from}-to-${range.to}`,
  };
}
