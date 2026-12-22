/**
 * Phase 5 Step 8a (docs/PHASE5_STEP8_PLAN.md §4, §5, §7): sales reports, the report API in every format, permissions,
 * limits and the audit of every export. Figures are worked out by hand below.
 */
import { beforeAll, describe, expect, it } from "vitest";
import readXlsxFile from "read-excel-file/node";
import { prisma } from "@/server/db";
import { createSale, postSale, reverseSale } from "@/server/modules/sales/service";
import { createSalesReturn, postSalesReturn } from "@/server/modules/sales/returns";
import { createCustomer } from "@/server/modules/customers/service";
import { grossProfitRegister } from "@/server/modules/sales/registers";
import { createRep } from "@/server/modules/sr/service";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { comparisonRange, reportQuery, reportRange } from "@/server/modules/reports/filters";
import { REPORT_KEYS, runReport, type ReportKey } from "@/server/modules/reports/service";
import { assertExportSize } from "@/server/reports/export-audit";
import { GET as reportGet } from "@/app/api/v1/reports/[report]/route";
import { GET as salesExport } from "@/app/api/v1/sales/export/route";
import { GET as registersExport } from "@/app/api/v1/sales/registers/export/route";
import { GET as collectionsExport } from "@/app/api/v1/collections/export/route";
import { GET as pendingExport } from "@/app/api/v1/orders/pending/export/route";
import { GET as customersExport } from "@/app/api/v1/customers/export/route";
import { GET as ledgerExport } from "@/app/api/v1/customers/[id]/ledger/export/route";
import { GET as duesExport } from "@/app/api/v1/customers/dues/export/route";
import { GET as srExport } from "@/app/api/v1/sr/export/route";
import { GET as stockExport } from "@/app/api/v1/stock/export/route";
import { freshDb, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithCustomRole, userWithRole } from "../helpers";
import { call, ctx, req } from "../http";
import type { AuthContext } from "@/server/auth/session";

const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error("expected a refusal"); };
const DEC = { from: "2026-12-01", to: TODAY };
const q = (x: Record<string, string> = {}) => reportQuery.parse({ ...DEC, ...x });
const EVIL = "=HYPERLINK(1)";
let admin: AuthContext;
let who: Awaited<ReturnType<typeof superAdmin>>;
let rep: { id: string };
let north: { id: string };
let dealer: { id: string };
let shop: { id: string };
let soap: { id: string; categoryId: string };

/**
 * Soap 100 / Rice 50 (another category, a brand). Dealer (area North, SR Kamal) buys wholesale; the shop has no area or SR.
 *  A 02-12 dealer: 10 soap − item discount 10 = 990, 4 rice = 200; invoice discount 119 → net 1,071; delivery 30 is not a sale
 *  B 05-12 shop, retail: 3 soap = 300
 *  C 06-12 dealer: 1 soap, reversed → not counted
 *  D 20-11 dealer: 2 soap = 200 (the earlier period)
 *  Return 10-12 of A: 2 soap, its share of the discounts taken off → credited value from the document
 *  Return 12-12 of D (a November invoice): 1 soap = 100 → counts in December (OD-27)
 */
beforeAll(async () => {
  await freshDb();
  who = await superAdmin();
  admin = who.auth;
  const s = await makeSellable({ name: "সাবান কৃষ্ণ", wholesale: "100", retail: "100" });
  const r = await makeSellable({ name: "Rice", wholesale: "50", retail: "50", kg: true });
  const grocery = await prisma.productCategory.create({ data: { name: "Grocery" } });
  const brand = await prisma.brand.create({ data: { name: "Miniket" } });
  await prisma.product.update({ where: { id: r.id }, data: { categoryId: grocery.id, brandId: brand.id } });
  soap = { id: s.id, categoryId: s.categoryId };
  await receiveStock(s.id, "100", "80", "2026-11-01");
  await receiveStock(r.id, "100", "40", "2026-11-01");
  north = await prisma.area.create({ data: { name: "Dhaka North", nameKey: "dhaka north" } });
  rep = await createRep(admin, { name: "Kamal Hossain", type: "SR", mobile: "01711111111" } as never, meta);
  dealer = await createCustomer(admin, { name: "Karim Traders", mobile: "01812345678", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "50000", areaId: north.id }, meta);
  shop = await createCustomer(admin, { name: EVIL, mobile: "01812345679", type: "RETAIL", defaultTier: "RETAIL", creditLimit: "50000" }, meta);
  const sell = async (date: string, customerId: string, channel: string, items: unknown[], extra: Record<string, unknown> = {}) => {
    const x = await createSale(admin, { date, customerId, channel, items, ...extra } as never, meta);
    await postSale(admin, x.id, {}, meta);
    return x.id;
  };
  const d = await sell("2026-11-20", dealer.id, "WHOLESALE", [{ productId: s.id, qty: "2" }]);
  await setCustomerRep(admin, dealer.id, { repId: rep.id, reason: "Route" }, meta); // from now on: D was sold without a rep
  const a = await sell("2026-12-02", dealer.id, "WHOLESALE", [{ productId: s.id, qty: "10", discount: "10" }, { productId: r.id, qty: "4" }], { invoiceDiscount: "119", deliveryCharge: "30" });
  await sell("2026-12-05", shop.id, "RETAIL", [{ productId: s.id, qty: "3" }]);
  const c = await sell("2026-12-06", dealer.id, "WHOLESALE", [{ productId: s.id, qty: "1" }]);
  await reverseSale(admin, c, { date: "2026-12-06", reason: "Entered twice" }, meta);
  const back = async (saleId: string, qty: string, date: string) => {
    const line = await prisma.saleItem.findFirstOrThrow({ where: { saleId, productId: s.id } });
    const x = await createSalesReturn(admin, { date, saleId, items: [{ saleItemId: line.id, qty }] }, meta);
    await postSalesReturn(admin, x.id, {}, meta);
  };
  await back(a, "2", "2026-12-10");
  await back(d, "1", "2026-12-12");
});

const rowsOf = async (key: ReportKey, x: Record<string, string> = {}) => (await runReport(admin, key, q(x))).rows;

describe("sales reports", () => {
  it("product, category, brand: quantities, discounts, returns on their own date, reversed invoice left out", async () => {
    // Invoice discount 119 on 1,190: soap 99, rice 20. Soap of A = 891 net for 10 → 2 back = 178.20.
    const p = await runReport(admin, "sales-by-product", q());
    expect(p.rows.map((r) => [r.name, r.sold, r.returnedQty, r.netQty, r.sales, r.returns, r.net])).toEqual([
      ["সাবান কৃষ্ণ", "13.000", "3.000", "10.000", "1191.00", "278.20", "912.80"],
      ["Rice", "4.000", "0.000", "4.000", "180.00", "0.00", "180.00"],
    ]);
    expect(p.totals).toMatchObject({ code: "Total", sales: "1371.00", returns: "278.20", net: "1092.80" });
    expect((await rowsOf("sales-by-category")).map((r) => [r.name, r.net])).toEqual([["Test Category", "912.80"], ["Grocery", "180.00"]]);
    expect((await rowsOf("sales-by-brand")).map((r) => [r.name, r.net])).toEqual([["No brand", "912.80"], ["Miniket", "180.00"]]);
  });

  it("customer, SR / DSR, area, channel: a return follows its invoice's rep and channel", async () => {
    expect((await rowsOf("sales-by-customer")).map((r) => [r.name, r.sales, r.returns, r.net])).toEqual([["Karim Traders", "1071.00", "278.20", "792.80"], [EVIL, "300.00", "0.00", "300.00"]]);
    const reps = await rowsOf("sales-by-rep");
    expect(reps.reduce((n, r) => n + Number(r.net), 0)).toBeCloseTo(1092.8, 2);
    expect(reps.find((r) => r.name === "Kamal Hossain")).toMatchObject({ sales: "1071.00", returns: "178.20", net: "892.80" });
    expect(reps.find((r) => r.name === "No SR / DSR")).toMatchObject({ sales: "300.00", returns: "100.00", net: "200.00" });
    expect((await rowsOf("sales-by-area")).map((r) => [r.name, r.net])).toEqual([["Dhaka North", "792.80"], ["No area", "300.00"]]);
    expect((await rowsOf("sales-by-channel")).map((r) => [r.name, r.net])).toEqual([["Wholesale", "792.80"], ["Retail", "300.00"]]);
  });

  it("every grouping gives one total, equal to the documents and to the ledger", async () => {
    for (const key of REPORT_KEYS.filter((k) => k.startsWith("sales-by-"))) expect((await runReport(admin, key, q())).totals, key).toMatchObject({ sales: "1371.00", returns: "278.20", net: "1092.80" });
    const docs = await prisma.sale.aggregate({ where: { status: "POSTED", date: { gte: new Date("2026-12-01"), lte: new Date(TODAY) } }, _sum: { subtotal: true, invoiceDiscount: true } });
    expect(Number(docs._sum.subtotal) - Number(docs._sum.invoiceDiscount)).toBeCloseTo(1371, 2);
    const ret = await prisma.salesReturn.aggregate({ where: { status: "POSTED", date: { gte: new Date("2026-12-01") } }, _sum: { total: true } });
    expect(ret._sum.total!.toString()).toBe("278.2");
    const led = await prisma.$queryRaw<{ net: string }[]>`
      SELECT SUM(l."credit" - l."debit")::text AS net FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
      WHERE c."systemKey" IN ('SALES_WHOLESALE', 'SALES_RETAIL', 'SALES_DISCOUNT', 'SALES_RETURNS') AND l."date" BETWEEN '2026-12-01' AND ${TODAY}::date`;
    expect(Number(led[0].net)).toBeCloseTo(1092.8, 2);
    // The Phase 3 register takes a return back from its invoice, so December there has only A's return (OD-27).
    const gp = await grossProfitRegister(DEC);
    expect([gp.totals.netSales, gp.totals.returns]).toEqual(["1371.00", "178.20"]);
  });

  it("filters, and the comparison with an earlier period", async () => {
    expect((await runReport(admin, "sales-by-product", q({ repId: rep.id }))).totals).toMatchObject({ net: "892.80" });
    expect((await runReport(admin, "sales-by-customer", q({ areaId: north.id }))).totals).toMatchObject({ net: "792.80" });
    expect((await runReport(admin, "sales-by-customer", q({ categoryId: soap.categoryId, channel: "RETAIL" }))).totals).toMatchObject({ net: "300.00" });
    const named = await runReport(admin, "sales-by-area", q({ areaId: north.id, repId: rep.id, channel: "WHOLESALE" }));
    expect(named.filters).toEqual([["Period", "01-12-2026 to 15-12-2026"], ["Channel", "Wholesale"], ["SR / DSR", "Kamal Hossain"], ["Area", "Dhaka North"]]);
    const c = await runReport(admin, "sales-by-customer", q({ compare: "previous" }));
    expect(c.filters[1]).toEqual(["Compared with", "16-11-2026 to 30-11-2026"]);
    expect(c.rows.map((r) => [r.name, r.net, r.before, r.change, r.changePct])).toEqual([["Karim Traders", "792.80", "200.00", "592.80", "296.4"], [EVIL, "300.00", "0.00", "300.00", null]]);
    expect(c.totals).toMatchObject({ net: "1092.80", before: "200.00", change: "892.80", changePct: "446.4" });
    // Something sold only in the earlier period still has a row.
    const later = await runReport(admin, "sales-by-customer", reportQuery.parse({ from: "2026-12-14", to: "2026-12-15", compare: "previous" }));
    expect(later.rows.map((r) => [r.name, r.net, r.before])).toEqual([["Karim Traders", "0.00", "-100.00"]]);
  });

  it("date rules: comparison dates, at most 24 months, invalid dates refused", async () => {
    expect(comparisonRange({ from: "2028-02-01", to: "2028-02-29" }, "year")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    expect(comparisonRange({ from: "2026-03-01", to: "2026-03-31" }, "previous")).toEqual({ from: "2026-01-29", to: "2026-02-28" });
    expect(reportRange({ from: "2025-01-01", to: "2026-12-31" })).toBeTruthy();
    expect(() => reportRange({ from: "2024-12-31", to: "2026-12-31" })).toThrow(/at most 24 months/);
    expect(() => reportRange({ from: "2026-12-02", to: "2026-12-01" })).toThrow(/on or after/);
    expect(() => reportRange({ from: "2026-02-30", to: "2026-03-01" })).toThrow(/valid date/);
  });
});

describe("report API and exports", () => {
  const url = (key: string, format: string) => `/api/v1/reports/${key}?from=${DEC.from}&to=${DEC.to}&format=${format}`;
  const get = (key: string, format: string, w: { token: string; csrf: string }) => call(reportGet, url(key, format), w, { params: { report: key } });

  it("JSON, CSV and Excel carry the same figures; the audit entry has filters and row count, never data", async () => {
    const json = (await get("sales-by-customer", "json", who)).json.data as { rows: { name: string; net: string }[]; total: number; totals: { net: string } };
    expect([json.total, json.totals.net]).toEqual([2, "1092.80"]);
    const csv = await get("sales-by-customer", "csv", who);
    expect(csv.text).toContain(`'${EVIL}`);
    for (const r of json.rows) expect(csv.text).toContain(r.net);
    const res = await reportGet(req(url("sales-by-customer", "xlsx"), { token: who.token }), ctx({ report: "sales-by-customer" }));
    expect(res.headers.get("content-disposition")).toContain("sales-by-customer-2026-12-01-to-2026-12-15.xlsx");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const [{ data }] = await readXlsxFile(Buffer.from(await res.arrayBuffer())) as unknown as { data: unknown[][] }[];
    const body = data.filter((r) => json.rows.some((x) => x.name === r[1]));
    expect(body.map((r) => [r[1], (r[4] as number).toFixed(2)])).toEqual(json.rows.map((r) => [r.name, r.net]));
    const pdf = await reportGet(req(url("sales-by-product", "pdf"), { token: who.token }), ctx({ report: "sales-by-product" }));
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
    const logs = await prisma.auditLog.findMany({ where: { action: "EXPORT", entity: "Report" }, orderBy: { createdAt: "asc" } });
    expect(logs.map((l) => [l.entityId, (l.after as { format: string }).format, (l.after as { rowCount: number }).rowCount])).toEqual([["sales-by-customer", "CSV", 2], ["sales-by-customer", "XLSX", 2], ["sales-by-product", "PDF", 2]]);
    expect(logs[0].after).toMatchObject({ filters: DEC });
    expect(JSON.stringify(logs)).not.toContain("Karim Traders");
  });

  it("permissions: reports and the module's own view right; EXPORT for files; SR and Data Entry refused", async () => {
    for (const role of ["ADMIN", "ACCOUNTANT", "MANAGER", "SALES_MANAGER"]) {
      const u = await userWithRole(role);
      for (const f of ["json", "csv", "xlsx", "pdf"]) expect((await get("sales-by-rep", f, u)).status, `${role} ${f}`).toBe(200);
    }
    for (const role of ["SALES_REPRESENTATIVE", "DATA_ENTRY_OPERATOR"]) expect((await get("sales-by-rep", "json", await userWithRole(role))).status, role).toBe(403);
    const viewer = await userWithCustomRole("REPORT_VIEW", [["reports", "VIEW"], ["sales", "VIEW"]]);
    expect((await get("sales-by-rep", "json", viewer)).status).toBe(200);
    for (const f of ["csv", "xlsx", "pdf"]) expect((await get("sales-by-rep", f, viewer)).status, f).toBe(403);
    expect(await fail(runReport(viewer.auth, "sales-by-rep", q(), "PRINT"))).toMatch(/permission to print/);
    const noSales = await userWithCustomRole("REPORT_NO_SALES", [["reports", "VIEW"], ["reports", "EXPORT"]]);
    expect((await get("sales-by-rep", "json", noSales)).status).toBe(403);
    // An SR self-service account is refused even with every report right.
    expect(await fail(runReport({ ...admin, isSuperAdmin: false, permissions: viewer.auth.permissions, selfServiceRepId: rep.id }, "sales-by-rep", q()))).toBeTruthy();
    expect((await get("toString", "json", who)).status).toBe(404);
    expect((await call(reportGet, "/api/v1/reports/sales-by-rep?from=2020-01-01&to=2026-12-31", who, { params: { report: "sales-by-rep" } })).status).toBe(422);
  });

  it("a file above its limit is refused, not cut (OD-29)", () => {
    expect(() => assertExportSize(10_000, "xlsx")).not.toThrow();
    expect(() => assertExportSize(10_001, "csv")).toThrow(/at most 10,000 rows and this has 10,001/);
    expect(() => assertExportSize(2_000, "pdf")).not.toThrow();
    expect(() => assertExportSize(2_001, "pdf")).toThrow(/use Excel or CSV/);
    expect(() => assertExportSize(2_001, "print")).toThrow(/at most 2,000/);
  });

  it("the nine older CSV exports are audited too, and keep their layout", async () => {
    const cases = [
      ["sales-invoices", salesExport, "/sales/export"], ["sales-register", registersExport, `/sales/registers/export?tab=sales&from=${DEC.from}&to=${DEC.to}`],
      ["profit-register", registersExport, `/sales/registers/export?tab=profit&from=${DEC.from}&to=${DEC.to}`], ["collections", collectionsExport, "/collections/export"],
      ["pending-orders", pendingExport, "/orders/pending/export"], ["customers", customersExport, "/customers/export?search=Karim"],
      ["customer-ledger", ledgerExport, "/customers/x/ledger/export"], ["customer-dues", duesExport, "/customers/dues/export"],
      ["sr-dsr", srExport, "/sr/export"], ["stock-valuation", stockExport, "/stock/export"],
    ] as const;
    for (const [name, route, path] of cases) {
      const r = await call(route, `/api/v1${path}`, who, { params: { id: dealer.id } });
      expect(r.status, name).toBe(200);
      const logs = await prisma.auditLog.findMany({ where: { action: "EXPORT", entity: "Report", entityId: name } });
      expect(logs, name).toHaveLength(1);
      expect(logs[0].after, name).toMatchObject({ format: "CSV", rowCount: expect.any(Number) });
    }
    expect((await prisma.auditLog.findFirstOrThrow({ where: { entityId: "customers" } })).after).toEqual({ report: "customers", format: "CSV", filters: { search: "Karim" }, rowCount: 1 });
  });
});
