/**
 * Phase 5 Step 8d (docs/PHASE5_STEP8_PLAN.md §14): the reports on two years of synthetic trading. `npm run test:scale`.
 * 1. Every report total equals the ledger, worked out here by separate SQL, for several periods and days.
 * 2. Every report and file is ready within a time limit, or refused above the size limits (OD-29).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import readXlsxFile from "read-excel-file/node";
import { prisma, Prisma } from "@/server/db";
import { dec, moneyStr } from "@/lib/money";
import { reportQuery } from "@/server/modules/reports/filters";
import { REPORT_DEFS, REPORT_KEYS, runReport, type ReportDef, type ReportKey } from "@/server/modules/reports/service";
import { REPORTS, type ReportKey as StatementKey } from "@/server/modules/accounting/reports";
import { EXPORT_LIMITS } from "@/lib/export-limits";
import { GET as reportGet } from "@/app/api/v1/reports/[report]/route";
import { GET as registerGet } from "@/app/api/v1/sales/registers/export/route";
import { GET as statementGet } from "@/app/api/v1/accounting/reports/[report]/route";
import { GET as dashboardGet } from "@/app/api/v1/dashboard/route";
import { runChecks } from "../../scripts/verify-ledgers";
import { createSale, postSale } from "@/server/modules/sales/service";
import { meta, superAdmin } from "../helpers";
import { ctx, req } from "../http";
import { buildScaleDb, FROM, TO } from "./build";

const PERIODS = [[FROM, TO], ["2025-06-15", "2026-02-14"], ["2026-11-01", "2026-11-30"]] as const;
const DAYS = ["2025-06-30", "2026-03-17", TO];
/** Slowest accepted answer, on a small machine that also runs the database. */
const SCREEN_MS = 5_000;
const FILE_MS = 15_000;

let who: Awaited<ReturnType<typeof superAdmin>>;
const run = (key: ReportKey, x: Record<string, string> = {}) => runReport(who.auth, key, reportQuery.parse(x));
const total = async (key: ReportKey, field: string, x: Record<string, string>) => (await run(key, x)).totals![field];
const times: { what: string; ms: number; rows: string }[] = [];

/** Debit − credit of system accounts between two days, straight from the journal lines. */
async function ledger(keys: string[], from: string | null, to: string, more: Prisma.Sql = Prisma.empty) {
  const [r] = await prisma.$queryRaw<{ v: string }[]>`
    SELECT COALESCE(SUM(l."debit" - l."credit"), 0)::text AS v FROM "journal_entry_lines" l JOIN "journal_entries" j ON j."id" = l."journalEntryId"
    JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE c."systemKey" = ANY(${keys}::text[]) AND j."date" <= ${to}::date
    AND (${from}::text IS NULL OR j."date" >= ${from}::date) ${more}`;
  return dec(r.v);
}

beforeAll(async () => {
  if (process.env.SCALE_REUSE !== "1") await buildScaleDb({ salesPerLaneDay: 2, productsPerLane: 60, customersPerLane: 60 });
  who = await superAdmin();
});
afterAll(() => {
  times.sort((a, b) => b.ms - a.ms);
  console.info(`\nSlowest answers:\n${times.slice(0, 60).map((t) => `${String(Math.round(t.ms)).padStart(6)} ms  ${t.what} (${t.rows})`).join("\n")}`);
});

it("the database is large and sound: every ledger check passes", async () => {
  const count = async (t: string) => Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*) AS n FROM "${t}"`))[0].n);
  const size = { invoices: await prisma.sale.count(), journalLines: await count("journal_entry_lines"), movements: await prisma.stockMovement.count(), receipts: await prisma.salesPayment.count(), customers: await prisma.customer.count(), products: await prisma.product.count(), messages: await count("sms_logs") };
  console.info(JSON.stringify(size));
  expect(size.invoices).toBeGreaterThan(EXPORT_LIMITS.xlsx);
  const start = performance.now();
  const results = await runChecks(process.env.DATABASE_URL!);
  times.push({ what: "db:verify", ms: performance.now() - start, rows: `${results.length} checks` });
  expect(results.filter((r) => !r.ok)).toEqual([]);
});

describe("every total equals the ledger", () => {
  it.each(PERIODS)("%s to %s", async (from, to) => {
    const q = { from, to };
    const net = (await ledger(["SALES_WHOLESALE", "SALES_RETAIL", "SALES_DISCOUNT", "SALES_RETURNS"], from, to)).neg();
    // Goods returned damaged leave COGS for "Damaged Stock Write-off"; in the gross profit reports they stay a cost.
    const cost = (await ledger(["COGS"], from, to)).plus(await ledger(["STOCK_DAMAGE"], from, to, Prisma.sql`AND j."source" = 'SALES_RETURN'`));
    for (const g of ["product", "category", "brand", "customer", "rep", "area", "channel"]) expect(await total(`sales-by-${g}` as ReportKey, "net", q), g).toBe(moneyStr(net));
    for (const g of ["product", "category", "customer", "rep"]) {
      const t = (await run(`profit-by-${g}` as ReportKey, q)).totals!;
      expect([t.net, t.cost, t.profit], g).toEqual([moneyStr(net), moneyStr(cost), moneyStr(net.minus(cost))]);
    }
    const received = (await ledger(["AR"], from, to, Prisma.sql`AND (j."source" IN ('CUSTOMER_COLLECTION', 'SR_COLLECTION') OR j."reversalOfId" IN (SELECT "id" FROM "journal_entries" WHERE "source" IN ('CUSTOMER_COLLECTION', 'SR_COLLECTION')))`)).neg();
    for (const g of ["rep", "account"]) expect(await total(`collections-by-${g}` as ReportKey, "total", q), g).toBe(moneyStr(received));
    const [{ billed }] = await prisma.$queryRaw<{ billed: string }[]>`SELECT COALESCE(SUM(c."amount"), 0)::text AS billed FROM "purchase_costs" c JOIN "purchases" p ON p."id" = c."purchaseId" WHERE p."status" = 'POSTED' AND c."paidFromAccountId" IS NULL AND p."date" BETWEEN ${from}::date AND ${to}::date`;
    const bought = (await ledger(["AP"], from, to, Prisma.sql`AND j."source" IN ('PURCHASE', 'PURCHASE_RETURN')`)).neg().minus(dec(billed));
    for (const g of ["supplier", "product"]) expect(await total(`purchases-by-${g}` as ReportKey, "net", q), g).toBe(moneyStr(bought));
    expect(await total("stock-movements", "value", q)).toBe(moneyStr(await ledger(["INVENTORY"], null, to)));
    expect(await total("field-cash", "closing", q)).toBe(moneyStr(await ledger(["SR_RECEIVABLE"], null, to)));
  });
  it.each(DAYS)("balances on %s", async (asOf) => {
    const ar = moneyStr(await ledger(["AR"], null, asOf));
    for (const g of ["customer", "rep", "area"]) expect(await total(`receivables-by-${g}` as ReportKey, "balance", { asOf }), g).toBe(ar);
    expect(await total("supplier-dues", "balance", { asOf })).toBe(moneyStr((await ledger(["AP"], null, asOf)).neg()));
    expect(await total("stock-summary", "value", { asOf })).toBe(moneyStr(await ledger(["INVENTORY"], null, asOf)));
    const reps = (await run("sr-balances", { asOf })).totals!;
    expect([reps.held, reps.commission]).toEqual([moneyStr(await ledger(["SR_RECEIVABLE"], null, asOf)), moneyStr((await ledger(["COMMISSION_PAYABLE"], null, asOf)).neg())]);
  });
});

/** One timed request. A file above its size limit must be refused with the message, not cut. */
async function timed(what: string, limit: number, send: () => Promise<Response>, format?: keyof typeof EXPORT_LIMITS) {
  const start = performance.now();
  const res = await send();
  const body = Buffer.from(await res.arrayBuffer());
  const ms = performance.now() - start;
  times.push({ what, ms, rows: res.status === 200 ? `${Math.round(body.length / 1024)} kB` : "refused: too many rows" });
  if (res.status !== 200) {
    expect(format, `${what}: ${body.toString().slice(0, 200)}`).toBeTruthy();
    expect(body.toString(), what).toContain(EXPORT_LIMITS[format!].toLocaleString("en-US"));
  }
  expect(ms, `${what} took ${Math.round(ms)} ms`).toBeLessThan(limit);
  return { status: res.status, body };
}
const get = (route: typeof reportGet, path: string, report?: string) => route(req(path, { token: who.token, csrf: who.csrf }), ctx(report ? { report } : {}));

describe("speed and size limits, over the longest period", () => {
  it.each(REPORT_KEYS)("%s", async (key) => {
    const def: ReportDef = REPORT_DEFS[key];
    const rep = (await prisma.salesRepresentative.findFirstOrThrow()).id;
    const filters = [...(def.filters.includes("period") ? [`from=${FROM}&to=${TO}`] : def.filters.includes("months") ? ["from=2025-01&to=2026-12"] : def.filters.includes("asOf") ? [`asOf=${TO}`] : []), ...(key === "sr-statement" ? [`repId=${rep}`] : [])].join("&");
    const url = `/api/v1/reports/${key}?${filters}`;
    const screen = await timed(`${key} screen`, SCREEN_MS, () => get(reportGet, url, key), "xlsx");
    const rows = screen.status === 200 ? (JSON.parse(screen.body.toString()) as { data: { rows: unknown[] } }).data.rows.length : Infinity;
    for (const format of ["csv", "xlsx", "pdf"] as const) {
      const r = await timed(`${key} ${format}`, FILE_MS, () => get(reportGet, `${url}&format=${format}`, key), format);
      expect(r.status === 200, `${key} ${format}: ${rows} rows`).toBe(rows <= EXPORT_LIMITS[format]);
    }
  });
  it("sales registers: refused above the limit, complete below it", async () => {
    for (const tab of ["sales", "collections", "returns", "profit"]) for (const [from, to] of [[FROM, TO], ["2026-01-01", TO], ["2026-11-01", "2026-11-30"]]) for (const format of ["csv", "xlsx", "pdf"] as const) {
      await timed(`register ${tab} ${from}… ${format}`, FILE_MS, () => get(registerGet, `/api/v1/sales/registers/export?tab=${tab}&from=${from}&to=${to}&format=${format}`), format);
    }
    const url = (from: string) => `/api/v1/sales/registers/export?tab=sales&from=${from}&to=${TO}&format=xlsx`;
    expect((await get(registerGet, url(FROM))).status).toBe(422);
    const sheet = (await readXlsxFile(Buffer.from(await (await get(registerGet, url("2026-01-01"))).arrayBuffer())))[0].data;
    const invoices = await prisma.sale.count({ where: { status: { not: "DRAFT" }, date: { gte: new Date("2026-01-01T00:00:00Z"), lte: new Date(`${TO}T00:00:00Z`) } } });
    expect(sheet.filter((r) => String(r[1] ?? "").startsWith("INV-"))).toHaveLength(invoices);
  });
  it.each(Object.keys(REPORTS) as StatementKey[])("statement %s", async (key) => {
    const [bank, supplier, ar] = [await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "BANK" } }), await prisma.supplier.findFirstOrThrow(), await prisma.chartOfAccount.findFirstOrThrow({ where: { systemKey: "AR" } })];
    const url = `/api/v1/accounting/reports/${key}?from=${FROM}&to=${TO}&asOf=${TO}&accountId=${ar.id}&moneyAccountId=${bank.id}&supplierId=${supplier.id}`;
    await timed(`statement ${key} screen`, SCREEN_MS, () => get(statementGet, url, key));
    for (const format of ["csv", "xlsx", "pdf"] as const) await timed(`statement ${key} ${format}`, FILE_MS, () => get(statementGet, `${url}&format=${format}`, key), format);
  });
  it("posting an invoice with payment, median of 15", async () => {
    const product = (await prisma.inventory.findFirstOrThrow({ where: { qtyOnHand: { gt: 100 } }, orderBy: { productId: "asc" } })).productId;
    const customer = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: false } });
    const bank = await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "BANK" } });
    const ms: number[] = [];
    for (let i = 0; i < 15; i += 1) {
      const start = performance.now();
      const s = await createSale(who.auth, { date: TO, customerId: customer.id, channel: "WHOLESALE", items: [{ productId: product, qty: "1" }] }, meta);
      await postSale(who.auth, s.id, { paidAmount: "10", moneyAccountId: bank.id }, meta);
      ms.push(performance.now() - start);
    }
    const median = ms.sort((a, b) => a - b)[7];
    times.push({ what: "create and post an invoice with payment", ms: median, rows: "median" });
    expect(median).toBeLessThan(2_000);
  });
  it("dashboard", async () => { await timed("dashboard", SCREEN_MS, () => get(dashboardGet, "/api/v1/dashboard")); });
});
