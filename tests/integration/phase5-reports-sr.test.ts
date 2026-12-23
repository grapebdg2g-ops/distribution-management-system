/**
 * Phase 5 Step 8c (docs/PHASE5_STEP8_PLAN.md §4, §7): SR/DSR, commission, target and delivery reports, and the Excel / PDF files of
 * the Phase 3 registers and Phase 4 statements. Figures worked out by hand from the story below and compared with the ledger.
 */
import { beforeAll, describe, expect, it } from "vitest";
import readXlsxFile from "read-excel-file/node";
import { prisma, withTx } from "@/server/db";
import { createRep } from "@/server/modules/sr/service";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { createCustomer } from "@/server/modules/customers/service";
import { createSale, postSale, reverseSale } from "@/server/modules/sales/service";
import { createSalesReturn, postSalesReturn } from "@/server/modules/sales/returns";
import { createFieldCollection, postFieldCollection } from "@/server/modules/sr/field-collections";
import { createDeposit, reverseDeposit } from "@/server/modules/sr/deposits";
import { requestAdjustment, reverseAdjustment, type AdjustmentKind } from "@/server/modules/sr/adjustments";
import { calculateStatement, createRule, submitStatement } from "@/server/modules/sr/commission";
import { createTarget } from "@/server/modules/sr/targets";
import { decide } from "@/server/modules/approvals/decide";
import { exportStatement, REPORTS, type ReportKey as StatementKey } from "@/server/modules/accounting/reports";
import { accountBalance } from "@/server/posting/ledger";
import { systemAccount } from "@/server/posting/accounts";
import { reportQuery } from "@/server/modules/reports/filters";
import { runReport, type ReportKey } from "@/server/modules/reports/service";
import { reportPdf } from "@/server/reports/pdf";
import { displayValue } from "@/server/reports/types";
import { GET as reportGet } from "@/app/api/v1/reports/[report]/route";
import { GET as registerGet } from "@/app/api/v1/sales/registers/export/route";
import { GET as statementGet } from "@/app/api/v1/accounting/reports/[report]/route";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, fundAccount, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithCustomRole, userWithRole } from "../helpers";
import { ctx, req } from "../http";
import { pdfTexts } from "../pdf-text";

let who: Awaited<ReturnType<typeof superAdmin>>;
let kamal: { id: string };
let babul: { id: string };
let cash: { id: string; coaId: string };

const run = (key: ReportKey, x: Record<string, string> = {}) => runReport(who.auth, key, reportQuery.parse({ asOf: TODAY, ...x }));
const pick = (rows: Record<string, string | null>[], ...keys: string[]) => rows.map((r) => keys.map((k) => r[k] ?? null));
const NOV = { from: "2026-11-01", to: "2026-11-30" };
const gl = async (key: "SR_RECEIVABLE" | "COMMISSION_PAYABLE", day: string) => (await accountBalance(prisma, (await systemAccount(prisma, key)).id, day)).abs().toFixed(2);

/**
 * Kamal (SR, 2 %): invoice 100 × 100 on 02-11; field collection 6,000 on 05-11; deposits 4,000 on 10-11 and 500 on 12-11 (reversed);
 * write-offs 300 on 20-11 and 100 on 21-11 (reversed); commission of November 120; offset 50 on 05-12. Target of November 20,000 / 5,000.
 * Babul (DSR, 1 %): invoice 10 × 100 on 03-12, field collection 1,000 on 04-12; November statement still a draft, no target.
 * Reversed invoice 1 × 100 on 06-12; return of 2 on 07-12 from Babul's invoice.
 */
beforeAll(async () => {
  await freshDb();
  who = await superAdmin();
  const admin = who.auth;
  cash = await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } });
  await fundAccount(cash.id, "1000");
  await prisma.systemSetting.upsert({ where: { key: "posting.journalApprovalThreshold" }, update: { value: "100000" }, create: { key: "posting.journalApprovalThreshold", value: "100000", group: "BUSINESS" } });
  const [maker, checker, third] = [await userWithRole("ACCOUNTANT"), await userWithRole("ACCOUNTANT"), await userWithRole("ACCOUNTANT")];
  const soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "100" });
  await receiveStock(soap.id, "500", "80", "2026-08-01");
  kamal = await createRep(admin, { name: "Kamal Hossain", type: "SR", mobile: "01911000001" }, meta);
  babul = await createRep(admin, { name: "Babul Mia", type: "DSR", mobile: "01911000002" }, meta);
  await createRule(admin, { repId: kamal.id, rate: "2", effectiveFrom: "2026-07-01" }, meta);
  await createRule(admin, { repId: babul.id, rate: "1", effectiveFrom: "2026-07-01" }, meta);
  await createTarget(admin, { repId: kamal.id, month: "2026-11", salesTarget: "20000", collectionTarget: "5000" }, meta);
  const customer = async (name: string, mobile: string, repId: string) => {
    const c = await createCustomer(admin, { name, mobile, type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "1000000" }, meta);
    await setCustomerRep(admin, c.id, { repId, reason: "Route" }, meta);
    return c.id;
  };
  const x = await customer("Karim Traders", "01811000001", kamal.id);
  const y = await customer("=Rahman Store", "01811000002", babul.id);
  const sell = async (date: string, customerId: string, qty: string) => {
    const s = await createSale(admin, { date, customerId, channel: "WHOLESALE", items: [{ productId: soap.id, qty }] }, meta);
    await postSale(admin, s.id, {}, meta);
    return s.id;
  };
  const field = async (date: string, customerId: string, amount: string) => { const f = await createFieldCollection(third.auth, { date, customerId, amount }, meta); await postFieldCollection(maker.auth, f.id, meta); };
  const deposit = (date: string, amount: string) => createDeposit(maker.auth, { date, repId: kamal.id, moneyAccountId: cash.id, amount, reference: `Slip ${amount}` }, meta);
  const adjust = async (kind: AdjustmentKind, date: string, amount: string) => {
    const r = await requestAdjustment(maker.auth, kind, { date, repId: kamal.id, amount, reason: "Counted short" }, meta);
    await decide(checker.auth, r.approvalId, "APPROVED", null, meta);
    return r.id;
  };
  await sell("2026-11-02", x, "100");
  await field("2026-11-05", x, "6000");
  await deposit("2026-11-10", "4000");
  const wrong = await deposit("2026-11-12", "500");
  await reverseDeposit(third.auth, wrong.id, { reason: "Wrong account" }, meta);
  await adjust("writeOff", "2026-11-20", "300");
  const found = await adjust("writeOff", "2026-11-21", "100");
  await reverseAdjustment(third.auth, "writeOff", found, { reason: "Cash was found" }, meta);
  const st = await calculateStatement(maker.auth, { repId: kamal.id, month: "2026-11" }, meta);
  await decide(checker.auth, (await submitStatement(maker.auth, st.id, meta)).approvalId, "APPROVED", null, meta);
  await calculateStatement(maker.auth, { repId: babul.id, month: "2026-11" }, meta);
  const y1 = await sell("2026-12-03", y, "10");
  await field("2026-12-04", y, "1000");
  await adjust("offset", "2026-12-05", "50");
  await requestAdjustment(maker.auth, "writeOff", { date: "2026-12-05", repId: kamal.id, amount: "10", reason: "Waiting" }, meta);
  await reverseSale(admin, await sell("2026-12-06", y, "1"), { date: "2026-12-06", reason: "Entered twice" }, meta);
  const line = await prisma.saleItem.findFirstOrThrow({ where: { saleId: y1 } });
  const back = await createSalesReturn(admin, { date: "2026-12-07", saleId: y1, items: [{ saleItemId: line.id, qty: "2" }] }, meta);
  await postSalesReturn(admin, back.id, {}, meta);
}, 60_000);

describe("SR / DSR reports", () => {
  it("balances agree with both ledgers on any day", async () => {
    const now = await run("sr-balances");
    expect(pick(now.rows, "name", "type", "held", "commission")).toEqual([["Babul Mia", "DSR", "1000.00", "0.00"], ["Kamal Hossain", "SR", "1650.00", "70.00"]]);
    expect(now.totals).toMatchObject({ held: "2650.00", commission: "70.00" });
    for (const day of ["2026-11-09", "2026-11-30", TODAY]) {
      const t = (await run("sr-balances", { asOf: day })).totals!;
      expect([t.held, t.commission], day).toEqual([await gl("SR_RECEIVABLE", day), await gl("COMMISSION_PAYABLE", day)]);
    }
    expect((await run("sr-balances", { repId: babul.id })).rows).toHaveLength(1);
  });
  it("statement: opening + collected − settled = closing, and the next month starts there", async () => {
    const nov = await run("sr-statement", { ...NOV, repId: kamal.id });
    expect(nov.rows[0]).toMatchObject({ narration: "Held at start", balance: "0.00" });
    expect(nov.rows).toHaveLength(8); // opening, collection, 2 deposits, 2 write-offs, 2 reversals
    expect(nov.totals).toMatchObject({ debit: "6600.00", credit: "4900.00", balance: "1700.00" });
    expect(nov.filters).toEqual([["Period", "01-11-2026 to 30-11-2026"], ["SR / DSR", "Kamal Hossain"]]);
    const dec = await run("sr-statement", { from: "2026-12-01", to: TODAY, repId: kamal.id });
    expect([dec.rows[0].balance, dec.totals!.balance]).toEqual(["1700.00", "1650.00"]);
    await expect(run("sr-statement")).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: "Choose an SR / DSR" });
  });
  it("deposits, write-offs and offsets: reversed ones listed, not counted; waiting requests not shown", async () => {
    const dep = await run("sr-deposits", NOV);
    expect(pick(dep.rows, "date", "status", "amount", "reference")).toEqual([["10-11-2026", "Posted", "4000.00", "Slip 4000"], ["12-11-2026", "Reversed", "500.00", "Slip 500"]]);
    expect(dep.totals!.amount).toBe("4000.00");
    expect((await run("sr-deposits", { ...NOV, repId: babul.id })).rows).toEqual([]);
    const wo = await run("sr-write-offs", { from: "2026-11-01", to: TODAY });
    expect(pick(wo.rows, "date", "amount")).toEqual([["20-11-2026", "300.00"], ["21-11-2026", "100.00"]]);
    expect(wo.rows[1].status).toMatch(/^Reversed 21-11-2026 \(SWR/);
    expect(wo.totals!.amount).toBe("300.00");
    const off = await run("commission-offsets", { from: "2026-12-01", to: TODAY });
    expect(pick(off.rows, "name", "amount", "status")).toEqual([["Kamal Hossain", "50.00", "Posted"]]);
  });
  it("commission statements by month, SR/DSR and status", async () => {
    const all = await run("commission-statements", { from: "2026-10", to: "2026-12" });
    expect(new Set(pick(all.rows, "month", "name", "status", "base", "amount").map((r) => r.join("|")))).toEqual(new Set(["Nov 2026|Babul Mia|Draft|0.00|0.00", "Nov 2026|Kamal Hossain|Posted|6000.00|120.00"]));
    const posted = await run("commission-statements", { from: "2026-11", to: "2026-11", status: "POSTED" });
    expect(posted.rows).toHaveLength(1);
    expect(posted.rows[0].entry).toMatch(/\S/);
    expect(posted.filters).toEqual([["Months", "Nov 2026"], ["Status", "Posted"]]);
    for (const [f, m] of [[{ from: "2026-12", to: "2026-11" }, "To must be on or after From"], [{ from: "2024-01", to: "2026-12" }, "Choose at most 24 months"], [{ from: "2026-13" }, "Choose a month"]] as const) {
      await expect(run("commission-statements", f)).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: m });
    }
  });
  it("target achievement: the target page's figures", async () => {
    const t = await run("target-achievement", { from: "2026-11", to: "2026-11" });
    expect(pick(t.rows, "name", "salesTarget", "sales", "salesPercent", "salesVariance", "collectionTarget", "collected", "collectionPercent", "collectionVariance")).toEqual(expect.arrayContaining([
      ["Kamal Hossain", "20000.00", "10000.00", "50.00", "-10000.00", "5000.00", "6000.00", "120.00", "1000.00"],
      ["Babul Mia", null, "0.00", null, null, null, "0.00", null, null],
    ]));
    expect(t.totals).toMatchObject({ salesTarget: "20000.00", sales: "10000.00", collected: "6000.00" });
    expect(displayValue("99.95", "percent")).toBe("99.95"); // never rounded up to 100
  });
  it("the books still agree", async () => { expect((await runChecks(process.env.DATABASE_URL!)).filter((c) => !c.ok)).toEqual([]); });
});

describe("delivery log", () => {
  it("recipients masked, no message text, filters; above a limit refused, never cut", async () => {
    const message = (i: number) => ({ event: "LOW_STOCK" as const, channel: "SMS" as const, recipient: "8801711999888", body: "Private text", templateCode: "LOW_STOCK", dedupKey: `LOW_STOCK:t-${i}`, userId: who.user.id, createdAt: new Date("2026-12-10T19:00:00Z") }); // 11-12-2026 01:00 in Dhaka
    await withTx((tx) => tx.messageLog.createMany({ data: [message(0)] }));
    const day = (d: string) => run("delivery-log", { from: d, to: d });
    expect((await day("2026-12-10")).rows).toEqual([]);
    const t = await day("2026-12-11");
    expect(pick(t.rows, "event", "medium", "status")).toEqual([["Low-stock alert (staff)", "SMS", "Queued"]]);
    expect(JSON.stringify(t)).not.toMatch(/8801711999888|01711999888|Private text/);
    expect((await run("delivery-log", { from: "2026-12-11", to: "2026-12-11", medium: "EMAIL" })).rows).toEqual([]);
    expect((await run("delivery-log", { from: "2026-12-11", to: "2026-12-11", delivery: "FAILED" })).rows).toEqual([]);

    const get = async (format: string) => reportGet(req(`/api/v1/reports/delivery-log?from=2026-12-11&to=2026-12-11&format=${format}`, { token: who.token }), ctx({ report: "delivery-log" }));
    await withTx((tx) => tx.messageLog.createMany({ data: Array.from({ length: 2000 }, (_, i) => message(i + 1)) }));
    expect([(await get("pdf")).status, (await get("xlsx")).status]).toEqual([422, 200]);
    await withTx((tx) => tx.messageLog.createMany({ data: Array.from({ length: 8000 }, (_, i) => message(i + 2001)) }));
    expect([(await get("json")).status, (await get("csv")).status]).toEqual([422, 422]);
  }, 60_000);
});

/** Money in reading order: from the CSV text and from the Excel cells. */
const csvMoney = (text: string) => text.split(/\r\n/).flatMap((l) => l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)).filter((c) => /^-?\d+\.\d{2}$/.test(c)).map(Number);
const sheet = async (r: Response) => (await readXlsxFile(Buffer.from(await r.arrayBuffer())) as unknown as { data: unknown[][] }[])[0].data;
const numbers = (d: unknown[][]) => d.flat().filter((c): c is number => typeof c === "number");

describe("files of the older registers and statements", () => {
  it("registers: Excel has the CSV's figures; every file is audited; permissions as for the CSV", async () => {
    const get = (tab: string, format: string, token = who.token) => registerGet(req(`/api/v1/sales/registers/export?tab=${tab}&from=2026-11-01&to=${TODAY}&format=${format}`, { token }), ctx({}));
    for (const tab of ["sales", "collections", "returns", "profit"]) {
      const csv = csvMoney(await (await get(tab, "csv")).text());
      const x = await sheet(await get(tab, "xlsx"));
      const margins = tab === "profit" ? numbers(x).filter((n) => !csv.includes(n)) : []; // margin % has one decimal in the CSV
      expect(numbers(x).filter((n) => !margins.includes(n)), tab).toEqual(csv);
      expect(csv.length, tab).toBeGreaterThan(1);
      const pdf = await get(tab, "pdf");
      expect(pdf.headers.get("content-type")).toBe("application/pdf");
      expect(pdf.headers.get("cache-control")).toBe("no-store");
      for (const f of ["CSV", "XLSX", "PDF"]) expect(await prisma.auditLog.count({ where: { action: "EXPORT", entityId: `${tab}-register`, after: { path: ["format"], equals: f } } }), `${tab} ${f}`).toBe(1);
    }
    expect((await sheet(await get("sales", "xlsx"))).flat()).toContain("=Rahman Store"); // text, not a formula
    const viewer = await userWithCustomRole("SALES_VIEW_ONLY", [["sales", "VIEW"]]);
    const exporter = await userWithCustomRole("SALES_EXPORTER", [["sales", "VIEW"], ["sales", "EXPORT"]]);
    for (const f of ["xlsx", "pdf"]) expect([(await get("sales", f, viewer.token)).status, (await get("sales", f, exporter.token)).status, (await get("profit", f, exporter.token)).status]).toEqual([403, 200, 403]);
  });
  it("statements: all eleven in Excel and PDF with the CSV's figures", async () => {
    const supplier = await prisma.supplier.findFirstOrThrow();
    const extra: Record<string, string> = { "general-ledger": `&accountId=${cash.coaId}`, cashbook: `&moneyAccountId=${cash.id}`, "supplier-statement": `&supplierId=${supplier.id}` };
    const reader = await userWithCustomRole("STATEMENT_READER", [["reports", "VIEW"], ["accounting", "VIEW"]]);
    for (const key of Object.keys(REPORTS) as StatementKey[]) {
      const get = (format: string, token = who.token) => statementGet(req(`/api/v1/accounting/reports/${key}?from=2026-08-01&to=${TODAY}&asOf=${TODAY}${extra[key] ?? ""}&format=${format}`, { token }), ctx({ report: key }));
      const csv = csvMoney(await (await get("csv")).text());
      const x = await sheet(await get("xlsx"));
      expect(numbers(x), key).toEqual(csv);
      expect(x[1][0], key).toBe(REPORTS[key]);
      if (!/^(voucher|expense|income)-/.test(key)) expect(csv.length, key).toBeGreaterThan(1);
      const p = { from: "2026-08-01", to: TODAY, asOf: TODAY, accountId: cash.coaId, moneyAccountId: cash.id, supplierId: supplier.id };
      const { table } = await exportStatement(who.auth, key, p, "pdf", meta);
      const texts = pdfTexts(await reportPdf(table, { company: "Test", by: "Test", at: "now" }, { compress: false }));
      for (const r of [...table.rows, ...(table.totals ? [table.totals] : [])]) for (const c of table.columns.filter((c) => c.type === "money")) if (r[c.key]) expect(texts, `${key} ${r[c.key]}`).toContain(displayValue(r[c.key], "money"));
      for (const f of ["csv", "xlsx", "pdf"]) expect((await get(f, reader.token)).status, `${key} ${f}`).toBe(403);
    }
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "EXPORT", entityId: "balance-sheet" }, orderBy: { createdAt: "desc" } });
    expect(log.after).toMatchObject({ report: "balance-sheet", format: "PDF" });
  });
});
