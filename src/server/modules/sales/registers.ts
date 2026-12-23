import "server-only";
import { settlementText } from "@/lib/sales-calc";
import { prisma, Prisma } from "../../db";
import { D, dec, moneyStr } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { EXPORT_LIMITS } from "../../reports/export-audit";
import { columnsOf, rowOf, type Cells } from "../../reports/from-cells";
import type { ReportTable } from "../../reports/types";

/**
 * Basic sales registers (plan §1.9). Read-only views over posted documents; every figure comes from
 * the documents and the stock ledger, never from editable totals. The full report suite is Phase 5.
 */

export type RegisterFilter = { from: string; to: string; customerId?: string; salesRepId?: string; channel?: string; search?: string };
const LIMIT = 5000;
/** The CSV reads one row past the export limit, so auditExport can refuse a register that is too long (OD-29) instead of cutting it. */
const EXPORT_READ = EXPORT_LIMITS.csv + 1;

const sum = <T,>(rows: T[], k: keyof T) => moneyStr(rows.reduce((a, r) => a.plus(dec(String(r[k] ?? 0))), new D(0)));

export async function salesRegister(f: RegisterFilter, limit = LIMIT) {
  const c: Prisma.Sql[] = [Prisma.sql`s."status" IN ('POSTED','REVERSED')`, Prisma.sql`s."date" BETWEEN ${f.from}::date AND ${f.to}::date`];
  if (f.customerId) c.push(Prisma.sql`s."customerId" = ${f.customerId}`);
  if (f.salesRepId) c.push(Prisma.sql`s."salesRepId" = ${f.salesRepId}`);
  if (f.channel) c.push(Prisma.sql`s."channel"::text = ${f.channel}`);
  if (f.search) c.push(Prisma.sql`(s."invoiceNo" ILIKE ${`%${f.search}%`} OR cu."name" ILIKE ${`%${f.search}%`})`);
  const rows = await prisma.$queryRaw<{
    id: string; date: Date; invoiceNo: string; customer: string; channel: string; rep: string | null; status: string;
    gross: string; itemDiscount: string; invoiceDiscount: string; vat: string; delivery: string; roundOff: string; total: string; paidAtSale: string;
  }[]>`
    SELECT s."id", s."date", s."invoiceNo", cu."name" AS customer, s."channel"::text AS channel, e."name" AS rep, s."status"::text AS status,
      (s."subtotal" + COALESCE(li.disc, 0))::text AS gross, COALESCE(li.disc, 0)::text AS "itemDiscount", s."invoiceDiscount"::text AS "invoiceDiscount",
      s."vatAmount"::text AS vat, s."deliveryCharge"::text AS delivery, s."roundOff"::text AS "roundOff", s."grandTotal"::text AS total, s."paidAtSale"::text AS "paidAtSale"
    FROM "sales" s
    JOIN "customers" cu ON cu."id" = s."customerId"
    LEFT JOIN "sales_representatives" r ON r."id" = s."salesRepId" LEFT JOIN "employees" e ON e."id" = r."employeeId"
    LEFT JOIN (SELECT "saleId", SUM("discount") AS disc FROM "sale_items" GROUP BY "saleId") li ON li."saleId" = s."id"
    WHERE ${Prisma.join(c, " AND ")}
    ORDER BY s."date", s."invoiceNo" LIMIT ${limit + 1}`;
  const posted = rows.filter((r) => r.status === "POSTED");
  return {
    rows: rows.slice(0, limit), truncated: rows.length > limit,
    totals: { invoices: posted.length, gross: sum(posted, "gross"), itemDiscount: sum(posted, "itemDiscount"), invoiceDiscount: sum(posted, "invoiceDiscount"), vat: sum(posted, "vat"), delivery: sum(posted, "delivery"), roundOff: sum(posted, "roundOff"), total: sum(posted, "total"), paidAtSale: sum(posted, "paidAtSale") },
  };
}

export async function collectionsRegister(f: RegisterFilter, limit = LIMIT) {
  const c: Prisma.Sql[] = [Prisma.sql`p."date" BETWEEN ${f.from}::date AND ${f.to}::date`];
  if (f.customerId) c.push(Prisma.sql`p."customerId" = ${f.customerId}`);
  if (f.salesRepId) c.push(Prisma.sql`p."collectedByRepId" = ${f.salesRepId}`);
  if (f.search) c.push(Prisma.sql`(p."receiptNo" ILIKE ${`%${f.search}%`} OR cu."name" ILIKE ${`%${f.search}%`} OR p."reference" ILIKE ${`%${f.search}%`})`);
  const rows = await prisma.$queryRaw<{ id: string; date: Date; receiptNo: string; customer: string; account: string; rep: string | null; reference: string | null; atSale: string | null; amount: string; status: string }[]>`
    SELECT p."id", p."date", p."receiptNo", cu."name" AS customer, COALESCE(a."name", 'SR/DSR (field collection)') AS account, e."name" AS rep, p."reference", s."invoiceNo" AS "atSale", p."amount"::text AS amount, p."status"::text AS status
    FROM "sales_payments" p
    JOIN "customers" cu ON cu."id" = p."customerId" LEFT JOIN "accounts" a ON a."id" = p."moneyAccountId"
    LEFT JOIN "sales" s ON s."id" = p."atSaleId"
    LEFT JOIN "sales_representatives" r ON r."id" = p."collectedByRepId" LEFT JOIN "employees" e ON e."id" = r."employeeId"
    WHERE ${Prisma.join(c, " AND ")}
    ORDER BY p."date", p."receiptNo" LIMIT ${limit + 1}`;
  const posted = rows.filter((r) => r.status === "POSTED");
  return {
    rows: rows.slice(0, limit), truncated: rows.length > limit,
    totals: { receipts: posted.length, amount: sum(posted, "amount"), atSale: sum(posted.filter((r) => r.atSale), "amount"), later: sum(posted.filter((r) => !r.atSale), "amount") },
  };
}

export async function returnsRegister(f: RegisterFilter, limit = LIMIT) {
  const c: Prisma.Sql[] = [Prisma.sql`t."status" = 'POSTED'`, Prisma.sql`t."date" BETWEEN ${f.from}::date AND ${f.to}::date`];
  if (f.customerId) c.push(Prisma.sql`t."customerId" = ${f.customerId}`);
  if (f.salesRepId) c.push(Prisma.sql`s."salesRepId" = ${f.salesRepId}`);
  if (f.search) c.push(Prisma.sql`(t."returnNo" ILIKE ${`%${f.search}%`} OR s."invoiceNo" ILIKE ${`%${f.search}%`} OR cu."name" ILIKE ${`%${f.search}%`})`);
  const rows = await prisma.$queryRaw<{ id: string; date: Date; returnNo: string; invoiceNo: string | null; saleId: string | null; customer: string; restock: boolean; refund: string | null; credit: string; refunded: string; credited: string; roundOff: string; cost: string; reason: string | null }[]>`
    SELECT t."id", t."date", t."returnNo", s."invoiceNo", s."id" AS "saleId", cu."name" AS customer, t."restock",
      CASE WHEN t."refundAmount" > 0 THEN a."name" END AS refund, t."total"::text AS credit,
      t."refundAmount"::text AS refunded, (t."total" - t."refundAmount" - t."roundOffAmount")::text AS credited, t."roundOffAmount"::text AS "roundOff",
      COALESCE((SELECT SUM(l."credit") FROM "journal_entry_lines" l JOIN "chart_of_accounts" ca ON ca."id" = l."accountId" WHERE l."journalEntryId" = t."journalEntryId" AND ca."systemKey" = 'COGS'), 0)::text AS cost,
      t."reason"
    FROM "sales_returns" t
    JOIN "customers" cu ON cu."id" = t."customerId" LEFT JOIN "sales" s ON s."id" = t."saleId" LEFT JOIN "accounts" a ON a."id" = t."refundAccountId"
    WHERE ${Prisma.join(c, " AND ")}
    ORDER BY t."date", t."returnNo" LIMIT ${limit + 1}`;
  return {
    rows: rows.slice(0, limit), truncated: rows.length > limit,
    totals: { returns: rows.length, credit: sum(rows, "credit"), cost: sum(rows, "cost"), refunded: sum(rows, "refunded"), credited: sum(rows, "credited"), roundOff: sum(rows, "roundOff") },
  };
}

/**
 * Gross profit by invoice: net sales (line totals less the invoice discount; VAT, delivery charge and
 * round-off excluded) − cost of sale from the stock ledger, less posted returns of the invoice at their
 * credited value and their cost. Goods returned damaged count as a loss of the invoice: their cost is not
 * given back here (in the books it moves from COGS to damaged-stock write-off).
 */
export async function grossProfitRegister(f: RegisterFilter, limit = LIMIT) {
  const c: Prisma.Sql[] = [Prisma.sql`s."status" = 'POSTED'`, Prisma.sql`s."date" BETWEEN ${f.from}::date AND ${f.to}::date`];
  if (f.customerId) c.push(Prisma.sql`s."customerId" = ${f.customerId}`);
  if (f.salesRepId) c.push(Prisma.sql`s."salesRepId" = ${f.salesRepId}`);
  if (f.channel) c.push(Prisma.sql`s."channel"::text = ${f.channel}`);
  if (f.search) c.push(Prisma.sql`(s."invoiceNo" ILIKE ${`%${f.search}%`} OR cu."name" ILIKE ${`%${f.search}%`})`);
  const rows = await prisma.$queryRaw<{ id: string; date: Date; invoiceNo: string; customer: string; netSales: string; cogs: string; returns: string; returnedCost: string; profit: string }[]>`
    SELECT s."id", s."date", s."invoiceNo", cu."name" AS customer,
      (s."subtotal" - s."invoiceDiscount")::text AS "netSales",
      COALESCE(mv.cost, 0)::text AS cogs, COALESCE(rt.credit, 0)::text AS returns, COALESCE(rt.cost, 0)::text AS "returnedCost",
      (s."subtotal" - s."invoiceDiscount" - COALESCE(mv.cost, 0) - COALESCE(rt.credit, 0) + COALESCE(rt.cost, 0))::text AS profit
    FROM "sales" s
    JOIN "customers" cu ON cu."id" = s."customerId"
    LEFT JOIN (SELECT "sourceId", -SUM("totalCost") AS cost FROM "stock_movements" WHERE "sourceType" = 'SALE' GROUP BY "sourceId") mv ON mv."sourceId" = s."id"
    LEFT JOIN (
      SELECT t."saleId", SUM(t."total") AS credit,
        SUM(COALESCE((SELECT SUM(m."totalCost") FROM "stock_movements" m WHERE m."sourceType" = 'SALES_RETURN' AND m."sourceId" = t."id"), 0)) AS cost
      FROM "sales_returns" t WHERE t."status" = 'POSTED' GROUP BY t."saleId"
    ) rt ON rt."saleId" = s."id"
    WHERE ${Prisma.join(c, " AND ")}
    ORDER BY s."date", s."invoiceNo" LIMIT ${limit + 1}`;
  const list = rows.slice(0, limit).map((r) => {
    const net = dec(r.netSales).minus(dec(r.returns));
    return { ...r, margin: net.gt(0) ? dec(r.profit).div(net).times(100).toFixed(1) : null };
  });
  const totals = { invoices: list.length, netSales: sum(list, "netSales"), cogs: sum(list, "cogs"), returns: sum(list, "returns"), returnedCost: sum(list, "returnedCost"), profit: sum(list, "profit"), margin: null as string | null };
  const net = dec(totals.netSales).minus(dec(totals.returns));
  totals.margin = net.gt(0) ? dec(totals.profit).div(net).times(100).toFixed(1) : null;
  return { rows: list, truncated: rows.length > limit, totals };
}

export const REGISTER_TABS = { sales: "Sales", collections: "Collections", returns: "Sales returns", profit: "Gross profit" } as const;
export type RegisterTab = keyof typeof REGISTER_TABS;

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Rows for CSV export (dates as DD-MM-YYYY by the caller's formatter). */
export async function registerCsv(tab: RegisterTab, f: RegisterFilter, fmt: (iso: string) => string): Promise<{ rows: (string | number | null)[][]; count: number }> {
  if (tab === "sales") {
    const d = await salesRegister(f, EXPORT_READ);
    return { count: d.rows.length, rows: [["Date", "Invoice", "Customer", "Channel", "SR/DSR", "Gross", "Item discount", "Invoice discount", "VAT", "Delivery", "Round-off", "Total", "Paid at sale", "Status"],
      ...d.rows.map((r) => [fmt(iso(r.date)), r.invoiceNo, r.customer, r.channel, r.rep ?? "", r.gross, r.itemDiscount, r.invoiceDiscount, r.vat, r.delivery, r.roundOff, r.total, r.paidAtSale, r.status]),
      ["", "Total (posted)", "", "", "", d.totals.gross, d.totals.itemDiscount, d.totals.invoiceDiscount, d.totals.vat, d.totals.delivery, d.totals.roundOff, d.totals.total, d.totals.paidAtSale, ""]] };
  }
  if (tab === "collections") {
    const d = await collectionsRegister(f, EXPORT_READ);
    return { count: d.rows.length, rows: [["Date", "Receipt", "Customer", "Account", "Collected by", "Reference", "Paid at sale of", "Amount", "Status"],
      ...d.rows.map((r) => [fmt(iso(r.date)), r.receiptNo, r.customer, r.account, r.rep ?? "", r.reference ?? "", r.atSale ?? "", r.amount, r.status]),
      ["", "Total (posted)", "", "", "", "", "", d.totals.amount, ""]] };
  }
  if (tab === "returns") {
    const d = await returnsRegister(f, EXPORT_READ);
    return { count: d.rows.length, rows: [["Date", "Return", "Invoice", "Customer", "Goods", "Refund account", "Credit", "Credited to account", "Refunded", "Round-off reversed", "Cost", "Reason"],
      ...d.rows.map((r) => [fmt(iso(r.date)), r.returnNo, r.invoiceNo ?? "", r.customer, r.restock ? "Back to stock" : "Damaged", r.refund ?? "", r.credit, r.credited, r.refunded, r.roundOff, r.cost, r.reason ?? ""]),
      ["", "Total", "", "", "", "", d.totals.credit, d.totals.credited, d.totals.refunded, d.totals.roundOff, d.totals.cost, ""]] };
  }
  const d = await grossProfitRegister(f, EXPORT_READ);
  return { count: d.rows.length, rows: [["Date", "Invoice", "Customer", "Net sales", "Cost of sale", "Returns", "Cost returned to stock", "Gross profit", "Margin %"],
    ...d.rows.map((r) => [fmt(iso(r.date)), r.invoiceNo, r.customer, r.netSales, r.cogs, r.returns, r.returnedCost, r.profit, r.margin ?? ""]),
    ["", "Total", "", d.totals.netSales, d.totals.cogs, d.totals.returns, d.totals.returnedCost, d.totals.profit, d.totals.margin ?? ""]] };
}

/** Column types of each register's CSV, for the Excel and PDF table made from the same rows. */
const TYPES: Record<RegisterTab, string> = { sales: "tttttmmmmmmmmt", collections: "tttttttmt", returns: "ttttttmmmmmt", profit: "tttmmmmmp" };
const NOTES: Record<RegisterTab, string[]> = {
  sales: ["A reversed invoice is listed but not counted in the total."],
  collections: ["A reversed receipt is listed but not counted in the total."],
  returns: [],
  profit: ["Net sales are line totals less the invoice discount, without VAT, delivery charge and round-off. Cost of sale comes from the stock ledger.", "Returns of an invoice are taken off that invoice, whatever their date. Goods returned damaged do not give their cost back."],
};

export async function registerTable(tab: RegisterTab, f: RegisterFilter, rows: Cells): Promise<ReportTable> {
  const [rep, customer] = await Promise.all([
    f.salesRepId ? prisma.salesRepresentative.findUnique({ where: { id: f.salesRepId }, select: { employee: { select: { name: true } } } }) : null,
    f.customerId ? prisma.customer.findUnique({ where: { id: f.customerId }, select: { name: true } }) : null,
  ]);
  const filters: [string, string][] = [["Period", `${formatDate(f.from)} to ${formatDate(f.to)}`]];
  if (f.channel && (tab === "sales" || tab === "profit")) filters.push(["Channel", f.channel === "WHOLESALE" ? "Wholesale" : "Retail"]);
  if (f.salesRepId) filters.push(["SR / DSR", rep?.employee.name ?? "Unknown"]);
  if (f.customerId) filters.push(["Customer", customer?.name ?? "Unknown"]);
  if (f.search) filters.push(["Search", f.search]);
  return { title: `${REGISTER_TABS[tab]} register`, filters, columns: columnsOf(rows[0], TYPES[tab]), rows: rows.slice(1, -1).map(rowOf), totals: rowOf(rows.at(-1)!), notes: NOTES[tab], fileName: `${tab}-register-${f.from}-to-${f.to}` };
}

export { settlementText };
