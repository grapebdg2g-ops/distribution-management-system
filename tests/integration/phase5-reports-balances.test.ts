/**
 * Phase 5 Step 8b (docs/PHASE5_STEP8_PLAN.md §4, §7): collections, receivables, gross profit, stock, purchases and supplier
 * dues. Every figure is worked out by hand from the story below and compared with the ledger. Read-only after beforeAll.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createSale, postSale, reverseSale } from "@/server/modules/sales/service";
import { createSalesReturn, postSalesReturn } from "@/server/modules/sales/returns";
import { createCollection, reverseCollection } from "@/server/modules/sales/collections";
import { createCustomer, dueList } from "@/server/modules/customers/service";
import { createRep } from "@/server/modules/sr/service";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { createFieldCollection, postFieldCollection } from "@/server/modules/sr/field-collections";
import { createDeposit } from "@/server/modules/sr/deposits";
import { createPurchase, postPurchase, recordSupplierPayment } from "@/server/modules/purchases/service";
import { createPurchaseReturn, postPurchaseReturn } from "@/server/modules/purchases/returns";
import { accountBalance } from "@/server/posting/ledger";
import { systemAccount } from "@/server/posting/accounts";
import { reportQuery } from "@/server/modules/reports/filters";
import { REPORT_DEFS, REPORT_KEYS, runReport, type ReportDef, type ReportKey } from "@/server/modules/reports/service";
import { todayISO } from "@/lib/dates";
import { displayValue } from "@/server/reports/types";
import { can, type AuthContext } from "@/server/auth/session";
import { GET as reportGet } from "@/app/api/v1/reports/[report]/route";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, fundAccount, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithRole } from "../helpers";
import { ctx, req } from "../http";

let who: Awaited<ReturnType<typeof superAdmin>>;
let admin: AuthContext;
let kamal: { id: string };
let north: { id: string };
let grocery: { id: string };
let cashId: string;
let tsup: { id: string };

const DEC = { from: "2026-12-01", to: TODAY };
const ALL = { from: "2026-08-01", to: TODAY };
/** Balances as at TODAY unless a test says otherwise, so the figures do not move with the calendar. */
const run = (key: ReportKey, x: Record<string, string> = {}) => runReport(admin, key, reportQuery.parse({ asOf: TODAY, ...x }));
const pick = (rows: Record<string, string | null>[], ...keys: string[]) => rows.map((r) => keys.map((k) => r[k]));
const gl = async (key: "AR" | "AP" | "INVENTORY" | "SR_RECEIVABLE", day: string) => (await accountBalance(prisma, (await systemAccount(prisma, key)).id, day)).toFixed(2);

/**
 * Purchases: Soap 100×80, Old 10×20 (01-08); Rice 40×40 (02-08); Idle 10×10 (01-12); Tea 10×10 − 10 discount + 5 transport billed by S2 (13-12).
 * Invoices: I1 10-08 shop Old 1×30 · I2 10-10 dealer Soap 10×100 · I3 10-11 dealer Soap 5×100 · I4 02-12 shop Rice 2×50 − 10 · I5 03-12 dealer Soap 1×100, reversed 04-12.
 * Money: dealer 300 on 20-11 (I2); shop 150 on 05-12 (I1, I4, 30 in advance); dealer 200 on 06-12, reversed 08-12;
 *        field collection 250 from the dealer on 07-12, 100 of it deposited on 09-12.
 * Returns: I3 1 soap back to stock 10-12, 1 soap damaged 11-12; Rice 8 back to the supplier 12-12. Supplier paid 5,000 on 14-12.
 */
beforeAll(async () => {
  await freshDb();
  who = await superAdmin();
  admin = who.auth;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "100000");
  grocery = await prisma.productCategory.create({ data: { name: "Grocery" } });
  north = await prisma.area.create({ data: { name: "Dhaka North", nameKey: "dhaka north" } });
  const soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "100" });
  const old = await makeSellable({ name: "Old lamp", wholesale: "30", retail: "30" });
  const rice = await makeSellable({ name: "Rice", wholesale: "50", retail: "50", kg: true, minStock: "50" });
  const idle = await makeSellable({ name: "Idle", wholesale: "15", retail: "15" });
  const tea = await makeSellable({ name: "Tea", wholesale: "15", retail: "15", minStock: "5" });
  await prisma.product.update({ where: { id: rice.id }, data: { categoryId: grocery.id } });
  await receiveStock(soap.id, "100", "80", "2026-08-01");
  await receiveStock(old.id, "10", "20", "2026-08-01");
  await receiveStock(rice.id, "40", "40", "2026-08-02");
  tsup = await prisma.supplier.findFirstOrThrow({ where: { code: "TSUP" } });

  kamal = await createRep(admin, { name: "Kamal Hossain", type: "SR", mobile: "01711111111" } as never, meta);
  const cust = (name: string, mobile: string, areaId?: string) => createCustomer(admin, { name, mobile, type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "50000", areaId }, meta);
  const dealer = await cust("Karim Traders", "01812345678", north.id);
  const shop = await cust("Rahman Store", "01812345679");
  await setCustomerRep(admin, dealer.id, { repId: kamal.id, reason: "Route" }, meta);
  const sell = async (date: string, customerId: string, productId: string, qty: string, extra: Record<string, unknown> = {}) => {
    const s = await createSale(admin, { date, customerId, channel: "WHOLESALE", items: [{ productId, qty }], ...extra } as never, meta);
    await postSale(admin, s.id, {}, meta);
    return s.id;
  };
  const collect = (date: string, customerId: string, amount: string) => createCollection(admin, { date, customerId, moneyAccountId: cashId, amount }, meta);
  await sell("2026-08-10", shop.id, old.id, "1");
  await sell("2026-10-10", dealer.id, soap.id, "10");
  const i3 = await sell("2026-11-10", dealer.id, soap.id, "5");
  await collect("2026-11-20", dealer.id, "300");
  await receiveStock(idle.id, "10", "10", "2026-12-01");
  await sell("2026-12-02", shop.id, rice.id, "2", { invoiceDiscount: "10" });
  const i5 = await sell("2026-12-03", dealer.id, soap.id, "1");
  await reverseSale(admin, i5, { date: "2026-12-04", reason: "Entered twice" }, meta);
  await collect("2026-12-05", shop.id, "150");
  const wrong = await collect("2026-12-06", dealer.id, "200");
  const field = await createFieldCollection(admin, { date: "2026-12-07", customerId: dealer.id, amount: "250" }, meta);
  await postFieldCollection((await userWithRole("ACCOUNTANT")).auth, field.id, meta);
  await reverseCollection(admin, wrong.id, { date: "2026-12-08", reason: "Wrong customer" }, meta);
  await createDeposit(admin, { date: "2026-12-09", repId: kamal.id, moneyAccountId: cashId, amount: "100" }, meta);
  const line = await prisma.saleItem.findFirstOrThrow({ where: { saleId: i3 } });
  for (const [date, restock] of [["2026-12-10", true], ["2026-12-11", false]] as const) {
    const r = await createSalesReturn(admin, { date, saleId: i3, restock, items: [{ saleItemId: line.id, qty: "1" }] }, meta);
    await postSalesReturn(admin, r.id, {}, meta);
  }
  const bought = await prisma.purchaseItem.findFirstOrThrow({ where: { productId: rice.id } });
  const back = await createPurchaseReturn(admin, { purchaseId: bought.purchaseId, date: "2026-12-12", reason: "Torn bags", items: [{ purchaseItemId: bought.id, qty: "8" }] }, meta);
  await postPurchaseReturn(admin, back.id, meta);
  const s2 = await prisma.supplier.create({ data: { code: "S2", companyName: "Sylhet Tea", mobile: "01711111112" } });
  const p = await createPurchase(admin, { date: "2026-12-13", supplierId: s2.id, discount: "10", items: [{ productId: tea.id, qty: "10", rate: "10" }], costs: [{ description: "Transport", amount: "5" }] }, meta);
  await postPurchase(admin, p.id, {}, meta);
  await recordSupplierPayment(admin, { supplierId: tsup.id, date: "2026-12-14", moneyAccountId: cashId, amount: "5000" }, meta);
}, 60_000);

it("the story itself is sound: every ledger check passes", async () => {
  expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
});

describe("collections", () => {
  it("by SR / DSR and by account: one total; reversed receipts left out; the deposit is not counted again", async () => {
    const rep = await run("collections-by-rep", DEC);
    expect(pick(rep.rows, "name", "receipts", "atSale", "later", "field", "total")).toEqual([["Kamal Hossain", "1", "0.00", "0.00", "250.00", "250.00"], ["No SR / DSR", "1", "0.00", "150.00", "0.00", "150.00"]]);
    expect(rep.totals).toMatchObject({ receipts: "2", total: "400.00" });
    const acc = await run("collections-by-account", DEC);
    expect(pick(acc.rows, "name", "total")).toEqual([["SR / DSR (field collection)", "250.00"], ["Cash in Hand", "150.00"]]);
    expect(acc.totals).toMatchObject({ total: "400.00" });
    expect((await run("collections-by-rep", { ...DEC, accountId: cashId })).totals).toMatchObject({ total: "150.00" });
    expect((await run("collections-by-account", { ...ALL, repId: kamal.id })).totals).toMatchObject({ total: "550.00" });
  });
  it("field cash: start + collected − deposited = end = the SR Receivable ledger", async () => {
    const t = await run("field-cash", DEC);
    expect(pick(t.rows, "name", "opening", "collected", "deposited", "writtenOff", "offset", "closing")).toEqual([["Kamal Hossain", "0.00", "250.00", "100.00", "0.00", "0.00", "150.00"]]);
    expect(t.totals!.closing).toBe(await gl("SR_RECEIVABLE", TODAY));
    const later = await run("field-cash", { from: "2026-12-08", to: "2026-12-10" });
    expect(pick(later.rows, "opening", "collected", "deposited", "closing")).toEqual([["250.00", "0.00", "100.00", "150.00"]]);
  });
});

describe("receivables", () => {
  const AGES = ["name", "d0_30", "d31_60", "d61_90", "d90p", "other", "advance", "balance"] as const;
  it("today: ageing by invoice date; grouped by today's SR / DSR and area; total = AR ledger", async () => {
    const t = await run("receivables-by-customer");
    expect(pick(t.rows, ...AGES)).toEqual([["Karim Traders", "0.00", "300.00", "450.00", "0.00", "0.00", "0.00", "750.00"], ["Rahman Store", "0.00", "0.00", "0.00", "0.00", "0.00", "30.00", "-30.00"]]);
    for (const key of ["receivables-by-customer", "receivables-by-rep", "receivables-by-area"] as const) expect((await run(key)).totals!.balance, key).toBe(await gl("AR", TODAY));
    expect(pick((await run("receivables-by-rep")).rows, "name", "customers", "balance")).toEqual([["Kamal Hossain", "1", "750.00"], ["No SR / DSR", "1", "-30.00"]]);
    expect(pick((await run("receivables-by-area")).rows, "name", "balance")).toEqual([["Dhaka North", "750.00"], ["No area", "-30.00"]]);
    expect((await run("receivables-by-customer", { repId: kamal.id, areaId: north.id })).totals).toMatchObject({ balance: "750.00" });
  });
  it("a past day shows that day: later payments, returns and reversals are not yet counted", async () => {
    // [day, dealer 0–30, 31–60, 61–90, shop 0–30, 90+]
    for (const [day, d0, d31, d61, s0, s90] of [
      ["2026-11-30", "500.00", "700.00", "0.00", "0.00", "30.00"], // before every December document
      ["2026-12-03", "600.00", "700.00", "0.00", "90.00", "30.00"], // the invoice reversed on 04-12 still stands
      ["2026-12-07", "500.00", "250.00", "0.00", "0.00", "0.00"], // the collection reversed on 08-12 still counts
      ["2026-12-08", "500.00", "450.00", "0.00", "0.00", "0.00"], // reversed that day
    ]) {
      const t = await run("receivables-by-customer", { asOf: day });
      const [dealer, shop] = t.rows;
      expect([dealer.d0_30, dealer.d31_60, dealer.d61_90, dealer.other, dealer.advance], day).toEqual([d0, d31, d61, "0.00", "0.00"]);
      expect([shop.d0_30, shop.d90p, shop.other], day).toEqual([s0, s90, "0.00"]);
      expect(t.totals!.balance, day).toBe(await gl("AR", day));
      expect((await dueList({ asOf: day })).totals.d0_30, day).toBe(t.totals!.d0_30); // the Phase 3 page agrees
    }
    await expect(run("receivables-by-customer", { asOf: "2099-01-01" })).rejects.toThrow(/future/);
  });
});

describe("gross profit", () => {
  it("cost from the stock movements; a damaged return stays a cost; four groupings, one total, equal to the ledger", async () => {
    const p = await run("profit-by-product", ALL);
    expect(pick(p.rows, "name", "sales", "returns", "net", "cost", "profit", "margin")).toEqual([
      ["Soap", "1500.00", "200.00", "1300.00", "1120.00", "180.00", "13.8"], ["Old lamp", "30.00", "0.00", "30.00", "20.00", "10.00", "33.3"], ["Rice", "90.00", "0.00", "90.00", "80.00", "10.00", "11.1"],
    ]);
    for (const key of ["profit-by-product", "profit-by-category", "profit-by-customer", "profit-by-rep"] as const) {
      expect((await run(key, ALL)).totals, key).toMatchObject({ net: "1420.00", cost: "1220.00", profit: "200.00", margin: "14.1" });
      // December has only I4 and the two returns.
      expect((await run(key, DEC)).totals, key).toMatchObject({ net: "-110.00", cost: "0.00", profit: "-110.00", margin: null });
    }
    const [l] = await prisma.$queryRaw<{ profit: string }[]>`
      SELECT SUM(l."credit" - l."debit")::text AS profit FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
      WHERE c."systemKey" IN ('SALES_WHOLESALE', 'SALES_RETAIL', 'SALES_DISCOUNT', 'SALES_RETURNS', 'COGS', 'STOCK_DAMAGE')`;
    expect(Number(l.profit)).toBe(200);
    expect(pick((await run("profit-by-customer", ALL)).rows, "name", "profit")).toEqual([["Karim Traders", "180.00"], ["Rahman Store", "20.00"]]);
  });
});

describe("stock", () => {
  it("summary = Inventory ledger, today and on a past day; category filter", async () => {
    const t = await run("stock-summary");
    expect(pick(t.rows, "name", "qty", "avgCost", "value")).toEqual([["Idle", "10.000", "10.0000", "100.00"], ["Old lamp", "9.000", "20.0000", "180.00"], ["Rice", "30.000", "40.0000", "1200.00"], ["Soap", "86.000", "80.0000", "6880.00"], ["Tea", "10.000", "9.5000", "95.00"]]);
    expect(t.totals!.value).toBe("8455.00");
    expect(t.totals!.value).toBe(await gl("INVENTORY", TODAY));
    const past = await run("stock-summary", { asOf: "2026-11-30" });
    expect([past.rows.length, past.totals!.value]).toEqual([3, "8580.00"]);
    expect(past.totals!.value).toBe(await gl("INVENTORY", "2026-11-30"));
    expect((await run("stock-summary", { categoryId: grocery.id })).totals!.value).toBe("1200.00");
    expect(displayValue("9.5000", "cost")).toBe("9.50");
    expect(displayValue("9.1234", "cost")).toBe("9.1234");
  });
  it("movements: start + in − out = end; only kinds that occurred have a column", async () => {
    const t = await run("stock-movements", DEC);
    expect(t.columns.map((c) => c.key)).toEqual(["code", "name", "unit", "start", "PURCHASE", "SALES_RETURN", "ADJUSTMENT_IN", "SALE", "PURCHASE_RETURN", "end", "value"]);
    expect(pick(t.rows, "name", "start", "PURCHASE", "SALES_RETURN", "ADJUSTMENT_IN", "SALE", "PURCHASE_RETURN", "end")).toEqual([
      ["Idle", "0.000", "10.000", "0.000", "0.000", "0.000", "0.000", "10.000"], ["Old lamp", "9.000", "0.000", "0.000", "0.000", "0.000", "0.000", "9.000"], ["Rice", "40.000", "0.000", "0.000", "0.000", "2.000", "8.000", "30.000"],
      ["Soap", "85.000", "0.000", "1.000", "1.000", "1.000", "0.000", "86.000"], ["Tea", "0.000", "10.000", "0.000", "0.000", "0.000", "0.000", "10.000"],
    ]);
    for (const r of t.rows) expect(Number(r.start) + Number(r.PURCHASE) + Number(r.SALES_RETURN) + Number(r.ADJUSTMENT_IN) - Number(r.SALE) - Number(r.PURCHASE_RETURN)).toBe(Number(r.end));
    expect(t.totals!.value).toBe(await gl("INVENTORY", TODAY));
  });
  it("slow and never-sold stock (OD-30); reorder list", async () => {
    // Slow stock is always as of the real today, so the ages are counted from it.
    const age = (iso: string) => Math.round((Date.parse(todayISO()) - Date.parse(iso)) / 86_400_000);
    const since = age("2026-08-10");
    const slow = await run("slow-stock", { days: String(since) }); // sold exactly N days ago: outside the last N days
    expect(pick(slow.rows, "name", "state", "lastSale", "days", "value")).toEqual([["Old lamp", "Slow", "10-08-2026", String(since), "180.00"], ["Idle", "Never sold", null, null, "100.00"], ["Tea", "Never sold", null, null, "95.00"]]);
    expect(pick((await run("slow-stock", { days: String(since + 1) })).rows, "name")).toEqual([["Idle"], ["Tea"]]);
    // Soap's reversed sale of 03-12 is not a sale: its last one is 10-11. Rice was sold on 02-12.
    expect(pick((await run("slow-stock", { days: String(age("2026-11-10")) })).rows, "name", "lastSale")).toEqual([["Soap", "10-11-2026"], ["Old lamp", "10-08-2026"], ["Idle", null], ["Tea", null]]);
    expect((await run("slow-stock")).filters).toContainEqual(["No sale in the last", "90 days"]);
    expect(pick((await run("reorder-list")).rows, "name", "qty", "min", "short")).toEqual([["Rice", "30.000", "50.000", "20.000"]]);
  });
});

describe("purchases and suppliers", () => {
  it("by supplier and by product: goods value after discount, returns on their own date, one total", async () => {
    const s = await run("purchases-by-supplier", ALL);
    expect(pick(s.rows, "name", "documents", "purchases", "returns", "net")).toEqual([["Test Supplier", "4", "9900.00", "320.00", "9580.00"], ["Sylhet Tea", "1", "90.00", "0.00", "90.00"]]);
    const p = await run("purchases-by-product", ALL);
    expect(p.totals).toMatchObject({ purchases: "9990.00", returns: "320.00", net: "9670.00" });
    expect(s.totals).toMatchObject({ documents: "5", purchases: "9990.00", returns: "320.00", net: "9670.00" });
    expect(pick(p.rows.filter((r) => r.name === "Rice"), "bought", "returnedQty", "netQty", "net")).toEqual([["40.000", "8.000", "32.000", "1280.00"]]);
    expect((await run("purchases-by-product", { ...ALL, supplierId: tsup.id, categoryId: grocery.id })).totals).toMatchObject({ net: "1280.00" });
    expect((await run("purchases-by-supplier", DEC)).totals).toMatchObject({ purchases: "190.00", returns: "320.00", net: "-130.00" });
  });
  it("supplier dues with ageing = AP ledger, today and on a past day", async () => {
    const t = await run("supplier-dues");
    expect(pick(t.rows, "name", "d0_30", "d90p", "other", "advance", "balance")).toEqual([["Sylhet Tea", "95.00", "0.00", "0.00", "0.00", "95.00"], ["Test Supplier", "100.00", "4480.00", "0.00", "0.00", "4580.00"]]);
    expect(t.totals!.balance).toBe(await gl("AP", TODAY));
    const past = await run("supplier-dues", { asOf: "2026-12-10" });
    expect(pick(past.rows, "d0_30", "d90p", "other", "advance", "balance")).toEqual([["100.00", "9800.00", "0.00", "0.00", "9900.00"]]);
    expect(past.totals!.balance).toBe(await gl("AP", "2026-12-10"));
  });
});

describe("rights and files of every report", () => {
  it("each role gets exactly the reports whose modules it may view, in every format", async () => {
    const expected: Record<string, number> = {};
    for (const role of ["ADMIN", "ACCOUNTANT", "MANAGER", "SALES_MANAGER", "DATA_ENTRY_OPERATOR", "SALES_REPRESENTATIVE"]) {
      const u = await userWithRole(role);
      for (const key of REPORT_KEYS) {
        const def: ReportDef = REPORT_DEFS[key];
        const ok = !["DATA_ENTRY_OPERATOR", "SALES_REPRESENTATIVE"].includes(role) && def.needs.every((m) => can(u.auth, m, "VIEW"));
        if (ok) expected[role] = (expected[role] ?? 0) + 1;
        for (const format of ["json", "csv"]) expect((await reportGet(req(`/api/v1/reports/${key}?${key === "sr-statement" ? `repId=${kamal.id}&` : ""}format=${format}`, { token: u.token }), ctx({ report: key }))).status, `${role} ${key} ${format}`).toBe(ok ? 200 : 403);
      }
    }
    // Accountant: no delivery log (no messaging right). Sales Manager: no purchases and no supplier dues.
    expect(expected).toEqual({ ADMIN: 32, ACCOUNTANT: 31, MANAGER: 32, SALES_MANAGER: 29 });
  });
  it("every report makes an Excel and a PDF file and one audit entry each", async () => {
    for (const key of REPORT_KEYS) {
      for (const [format, magic] of [["xlsx", "PK"], ["pdf", "%PDF-"]]) {
        const r = await reportGet(req(`/api/v1/reports/${key}?${key === "sr-statement" ? `repId=${kamal.id}&` : ""}format=${format}`, { token: who.token }), ctx({ report: key }));
        expect(r.status, `${key} ${format}`).toBe(200);
        expect(Buffer.from(await r.arrayBuffer()).toString("latin1").startsWith(magic), `${key} ${format}`).toBe(true);
        expect(await prisma.auditLog.count({ where: { action: "EXPORT", entityId: key, userId: who.auth.user.id, after: { path: ["format"], equals: format.toUpperCase() } } }), `${key} ${format}`).toBe(1);
      }
    }
  });
});
