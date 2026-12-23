/**
 * Phase 5 Step 5 — targets and performance (docs/PHASE5_PLAN.md M4, B8; docs/PHASE5_STEP5_PLAN.md, owner decisions
 * T1–T15 and U1–U5 of 17-12-2026): achievement from posted data through the shared query layer, reversals in the
 * month of reversal, the freeze after a posted commission statement (service, database, commit-time check),
 * permissions and self-service scoping, CSV export with audit, and the database guards.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ownerDb, ownerTx } from "../owner-db";
import { createRep, setRepUser, updateRep } from "@/server/modules/sr/service";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { createCustomer } from "@/server/modules/customers/service";
import { createSale, postSale, reverseSale } from "@/server/modules/sales/service";
import { createCollection, reverseCollection } from "@/server/modules/sales/collections";
import { createSalesReturn, postSalesReturn } from "@/server/modules/sales/returns";
import { createFieldCollection, postFieldCollection } from "@/server/modules/sr/field-collections";
import { calculateStatement, createRule, getStatement, submitStatement } from "@/server/modules/sr/commission";
import { achievementDetail, createTarget, getTarget, targetAchievementReport, updateTarget } from "@/server/modules/sr/targets";
import { decide } from "@/server/modules/approvals/decide";
import { lockPeriod } from "@/server/modules/accounting/period";
import { runChecks } from "../../scripts/verify-ledgers";
import { fundAccount, freshDb, makeSellable, meta, receiveStock, superAdmin, userWithCustomRole, userWithRole } from "../helpers";
import { call as rawCall } from "../http";
import type { AuthContext } from "@/server/auth/session";
import { GET as listGet, POST as createPost } from "@/app/api/v1/targets/route";
import { GET as oneGet, PATCH as onePatch } from "@/app/api/v1/targets/[id]/route";
import { GET as detailGet } from "@/app/api/v1/targets/detail/route";
import { GET as exportGet } from "@/app/api/v1/targets/export/route";

type Who = { user: { id: string }; auth: AuthContext; token: string; csrf: string };

let keyN = 0;
const call: typeof rawCall = (route, path, who, o = {}) => rawCall(route, path, who, o.method && o.method !== "GET" ? { idempotencyKey: `t-${Date.now()}-${++keyN}`, ...o } : o);
const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error("expected a refusal"); };
const sqlFail = (sql: string) => fail(ownerTx((tx) => tx.$executeRawUnsafe(sql)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let admin: AuthContext;
let adminId: string;
let cashId: string;
let soap: { id: string };
let repA: { id: string }; // SR
let repB: { id: string }; // DSR
let x: { id: string };
let maker: Who; // Accountant: calculates and submits statements
let checker: Who; // Accountant: approves statements
let mgr: Who; // Sales Manager: sr:EDIT, sets targets

const invoice = async (date: string, qty: string, extra: Record<string, unknown> = {}, pay: Record<string, unknown> = {}) => {
  const s = await createSale(admin, { date, customerId: x.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty }], ...extra }, meta);
  await postSale(admin, s.id, pay, meta);
  return prisma.sale.findUniqueOrThrow({ where: { id: s.id }, include: { items: true } });
};
const collect = (date: string, amount: string) => createCollection(admin, { date, customerId: x.id, moneyAccountId: cashId, amount }, meta);
const month = async (repId: string, m: string) => {
  const r = await targetAchievementReport({ month: m, repId }, null);
  return r.rows[0];
};
const got = async (repId: string, m: string) => {
  const r = await month(repId, m);
  return { sales: r.salesAchieved, collections: r.collectionAchieved };
};
/** Calculate, submit (maker) and approve (checker): the statement posts and freezes the month. */
const postStatement = async (repId: string, m: string) => {
  const c = await calculateStatement(maker.auth, { repId, month: m }, meta);
  const s = await submitStatement(maker.auth, c.id, meta);
  await decide(checker.auth, s.approvalId, "APPROVED", null, meta);
  return getStatement(c.id);
};

beforeEach(async () => {
  await freshDb();
  const sa = await superAdmin();
  admin = sa.auth;
  adminId = sa.user.id;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "100000");
  soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "110" });
  await receiveStock(soap.id, "2000", "80", "2026-08-01");
  repA = await createRep(admin, { name: "Kamal", type: "SR", mobile: "01911000001" }, meta);
  repB = await createRep(admin, { name: "Jamal", type: "DSR", mobile: "01911000002" }, meta);
  x = await createCustomer(admin, { name: "Store X", mobile: "01811000001", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "10000000" }, meta);
  await setCustomerRep(admin, x.id, { repId: repA.id, reason: "Route 1" }, meta);
  maker = await userWithRole("ACCOUNTANT");
  checker = await userWithRole("ACCOUNTANT");
  mgr = await userWithRole("SALES_MANAGER");
});

describe("achievement (B8, T1, C1, B6): from posted documents only", () => {
  it("§4.1: sales by the invoice's month; collections by allocation to each invoice's rep, whoever collected", async () => {
    const inv1 = await invoice("2026-09-10", "200"); // ৳20,000, rep A
    await setCustomerRep(admin, x.id, { repId: repB.id, reason: "Route change" }, meta); // reassignment moves nothing (T9)
    const inv2 = await invoice("2026-10-05", "150"); // ৳15,000, rep B
    expect([inv1.salesRepId, inv2.salesRepId]).toEqual([repA.id, repB.id]);
    const entry = await userWithRole("ACCOUNTANT");
    const fc = await createFieldCollection(entry.auth, { date: "2026-10-11", customerId: x.id, amount: "25000" }, meta);
    await postFieldCollection(maker.auth, fc.id, meta); // allocated: INV-1 ৳20,000 (A), INV-2 ৳5,000 (B)
    expect(await got(repA.id, "2026-09")).toEqual({ sales: "20000.00", collections: "0.00" });
    expect(await got(repA.id, "2026-10")).toEqual({ sales: "0.00", collections: "20000.00" });
    expect(await got(repB.id, "2026-10")).toEqual({ sales: "15000.00", collections: "5000.00" });

    // A's collection target ৳30,000 → 66.67 % (half up, T15); B's collection target 0 → "—" (T10).
    await createTarget(mgr.auth, { repId: repA.id, month: "2026-10", salesTarget: "0", collectionTarget: "30000" }, meta);
    await createTarget(mgr.auth, { repId: repB.id, month: "2026-10", salesTarget: "10000", collectionTarget: "0" }, meta);
    const a = await month(repA.id, "2026-10");
    expect([a.collectionPercent, a.collectionVariance, a.salesPercent, a.salesVariance]).toEqual(["66.67", "-10000.00", null, "0.00"]);
    const b = await month(repB.id, "2026-10");
    expect([b.salesPercent, b.salesVariance, b.collectionPercent, b.collectionVariance]).toEqual(["150.00", "5000.00", null, "5000.00"]);

    // Drill-down: the documents behind each figure.
    const d = await achievementDetail({ repId: repA.id, month: "2026-10" }, null);
    expect(d.lines.map((l) => [l.kind, l.date, l.amount, l.invoiceNo, l.receiptNo !== null, l.fieldCollectionId !== null])).toEqual([
      ["ALLOCATION", "2026-10-11", "20000.00", inv1.invoiceNo, true, true],
    ]);
    // The commission base (Step 4) of the same fixture agrees: A earns on ৳20,000, B on ৳5,000 for October.
    await createRule(admin, { repType: "SR", rate: "2", effectiveFrom: "2026-07-01" }, meta);
    await createRule(admin, { repType: "DSR", rate: "1", effectiveFrom: "2026-07-01" }, meta);
    await postStatement(repA.id, "2026-09");
    const ca = await postStatement(repA.id, "2026-10");
    expect(ca.base.toFixed(2)).toBe("20000.00");
    const cb = await postStatement(repB.id, "2026-10");
    expect(cb.base.toFixed(2)).toBe("5000.00");
  });

  it("T1: goods value after discounts; delivery charge and round-off are excluded", async () => {
    await invoice("2026-10-02", "205", { invoiceDiscount: "500", deliveryCharge: "300" }); // 20,500 − 500 = 20,000 (+ 300 delivery)
    await invoice("2026-10-20", "60", { invoiceDiscount: "0.40", roundOff: "0.40" }); // 6,000 − 0.40 = 5,999.60 (+ 0.40 round-off)
    await createTarget(mgr.auth, { repId: repA.id, month: "2026-10", salesTarget: "25000", collectionTarget: "0" }, meta);
    const r = await month(repA.id, "2026-10");
    expect([r.salesAchieved, r.salesPercent, r.salesVariance]).toEqual(["25999.60", "104.00", "999.60"]);
  });

  it("a return reduces sales in its own month; returns and refunds never reduce collection achievement (§4 M3)", async () => {
    const s = await invoice("2026-09-10", "200", {}, { paidAmount: "20000", moneyAccountId: cashId }); // paid at sale: a collection; the return below is refunded in cash
    expect(await got(repA.id, "2026-09")).toEqual({ sales: "20000.00", collections: "20000.00" });
    const rt = await createSalesReturn(admin, { date: "2026-10-03", saleId: s.id, refundAccountId: cashId, items: [{ saleItemId: s.items[0].id, qty: "20" }] }, meta);
    await postSalesReturn(admin, rt.id, {}, meta);
    expect(await got(repA.id, "2026-09")).toEqual({ sales: "20000.00", collections: "20000.00" }); // completed month unchanged
    expect(await got(repA.id, "2026-10")).toEqual({ sales: "-2000.00", collections: "0.00" });
    await createTarget(mgr.auth, { repId: repA.id, month: "2026-10", salesTarget: "1000", collectionTarget: "0" }, meta);
    expect((await month(repA.id, "2026-10")).salesPercent).toBe("-200.00"); // negative shown as calculated (U2)
  });

  it("only posted documents count; a customer without a rep counts for nobody; a DSR has its own achievement", async () => {
    await createSale(admin, { date: "2026-10-02", customerId: x.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "50" }] }, meta); // draft
    const y = await createCustomer(admin, { name: "Store Y", mobile: "01811000002", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "1000000" }, meta);
    const s = await createSale(admin, { date: "2026-10-03", customerId: y.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "10" }] }, meta);
    await postSale(admin, s.id, {}, meta);
    expect(await got(repA.id, "2026-10")).toEqual({ sales: "0.00", collections: "0.00" });
    const fc = await createFieldCollection(maker.auth, { date: "2026-10-04", customerId: x.id, amount: "100" }, meta); // pending only
    expect(fc.id).toBeTruthy();
    expect(await got(repA.id, "2026-10")).toEqual({ sales: "0.00", collections: "0.00" });
    await setCustomerRep(admin, x.id, { repId: repB.id, reason: "DSR route" }, meta);
    await invoice("2026-10-06", "10");
    expect(await got(repB.id, "2026-10")).toEqual({ sales: "1000.00", collections: "0.00" });
  });
});

describe("reversals count negatively in the month of reversal; completed months stay unchanged (T2)", () => {
  it("R-A: a collection reversed in a later month", async () => {
    await invoice("2026-09-10", "100"); // ৳10,000
    const c = await collect("2026-09-20", "10000");
    await invoice("2026-10-01", "60"); // ৳6,000
    await collect("2026-10-02", "6000");
    await reverseCollection(admin, c.id, { date: "2026-10-05", reason: "Cheque bounced" }, meta);
    expect((await got(repA.id, "2026-09")).collections).toBe("10000.00");
    expect((await got(repA.id, "2026-10")).collections).toBe("-4000.00"); // +6,000 − 10,000
    await createTarget(mgr.auth, { repId: repA.id, month: "2026-10", salesTarget: "0", collectionTarget: "8000" }, meta);
    const r = await month(repA.id, "2026-10");
    expect([r.collectionPercent, r.collectionVariance]).toEqual(["-50.00", "-12000.00"]); // U2
    const d = await achievementDetail({ repId: repA.id, month: "2026-10" }, null);
    expect(d.lines.filter((l) => l.measure === "COLLECTIONS").map((l) => [l.kind, l.date, l.amount])).toEqual([
      ["ALLOCATION", "2026-10-02", "6000.00"], ["COLLECTION_REVERSAL", "2026-10-05", "-10000.00"],
    ]);
  });

  it("R-B: one collection split over two reps' invoices, reversed later: each rep loses its own part", async () => {
    await invoice("2026-09-05", "200"); // A ৳20,000
    await setCustomerRep(admin, x.id, { repId: repB.id, reason: "Route change" }, meta);
    await invoice("2026-09-06", "150"); // B ৳15,000
    const c = await collect("2026-09-11", "25000"); // A 20,000; B 5,000
    await reverseCollection(admin, c.id, { date: "2026-10-10", reason: "Cheque bounced" }, meta);
    expect([(await got(repA.id, "2026-09")).collections, (await got(repB.id, "2026-09")).collections]).toEqual(["20000.00", "5000.00"]);
    expect([(await got(repA.id, "2026-10")).collections, (await got(repB.id, "2026-10")).collections]).toEqual(["-20000.00", "-5000.00"]);
  });

  it("R-C / R-D: an invoice reversed in a later month with its payment at sale; reversed in the same month nets to zero", async () => {
    const s = await invoice("2026-11-26", "120", {}, { paidAmount: "4000", moneyAccountId: cashId }); // N 12,000, ৳4,000 at sale
    await reverseSale(admin, s.id, { date: "2026-12-02", reason: "Wrong customer" }, meta);
    expect(await got(repA.id, "2026-11")).toEqual({ sales: "12000.00", collections: "4000.00" });
    expect(await got(repA.id, "2026-12")).toEqual({ sales: "-12000.00", collections: "-4000.00" });
    const t = await invoice("2026-12-10", "30");
    await reverseSale(admin, t.id, { date: "2026-12-12", reason: "Entered twice" }, meta);
    expect(await got(repA.id, "2026-12")).toEqual({ sales: "-12000.00", collections: "-4000.00" }); // INV-6 nets to 0
    const d = await achievementDetail({ repId: repA.id, month: "2026-12" }, null);
    expect(d.lines.map((l) => [l.kind, l.amount])).toEqual([
      ["INVOICE_REVERSAL", "-12000.00"], ["COLLECTION_REVERSAL", "-4000.00"], ["INVOICE", "3000.00"], ["INVOICE_REVERSAL", "-3000.00"],
    ]);
  });

  it("U1: documents count on their own dates; the accounting period lock keeps locked months from changing", async () => {
    const s = await invoice("2026-09-10", "100");
    const fy = await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } });
    await lockPeriod(admin, fy.id, { lockedThrough: "2026-09-30" }, meta);
    const rt = await createSalesReturn(admin, { date: "2026-09-25", saleId: s.id, items: [{ saleItemId: s.items[0].id, qty: "10" }] }, meta).catch((e: Error) => e);
    if (!(rt instanceof Error)) expect(await fail(postSalesReturn(admin, rt.id, {}, meta))).toMatch(/lock/i);
    expect(await fail(collect("2026-09-28", "500"))).toMatch(/lock/i);
    expect(await got(repA.id, "2026-09")).toEqual({ sales: "10000.00", collections: "0.00" });
    // An open month takes a back-dated document on its own date (U1).
    await collect("2026-10-03", "500");
    expect((await got(repA.id, "2026-10")).collections).toBe("500.00");
  });
});

describe("freeze (P5-Q10, T4, T5): once the rep's commission statement for the month is posted", () => {
  it("editable while the statement is draft, submitted or rejected; frozen once posted (a ৳0 statement too)", async () => {
    const t = await createTarget(mgr.auth, { repId: repA.id, month: "2026-10", salesTarget: "5000", collectionTarget: "4000" }, meta);
    const c = await calculateStatement(maker.auth, { repId: repA.id, month: "2026-10" }, meta);
    let v = (await updateTarget(mgr.auth, t.id, { salesTarget: "5500", expectedUpdatedAt: t.version }, meta)).version;
    const s = await submitStatement(maker.auth, c.id, meta);
    v = (await updateTarget(mgr.auth, t.id, { collectionTarget: "4500", expectedUpdatedAt: v }, meta)).version;
    await decide(checker.auth, s.approvalId, "REJECTED", "Recheck", meta);
    v = (await updateTarget(mgr.auth, t.id, { note: "After rejection", expectedUpdatedAt: v }, meta)).version;
    const s2 = await submitStatement(maker.auth, c.id, meta);
    await decide(checker.auth, s2.approvalId, "APPROVED", null, meta);
    const st = await prisma.commissionStatement.findUniqueOrThrow({ where: { id: c.id } });
    expect([st.status, st.amount.toFixed(2), st.journalEntryId]).toEqual(["POSTED", "0.00", null]);

    expect(await fail(updateTarget(mgr.auth, t.id, { salesTarget: "1", expectedUpdatedAt: v }, meta))).toMatch(/frozen: commission statement CMS-/);
    expect(await sqlFail(`UPDATE "sales_targets" SET "salesTarget" = 1, "updatedById" = '${adminId}' WHERE "id" = '${t.id}'`)).toMatch(/DMS_TARGET_FROZEN/);
    const row = await getTarget(t.id, null);
    expect([row.salesTarget, row.collectionTarget, row.note, row.frozen, row.statementNo]).toEqual(["5500.00", "4500.00", "After rejection", true, st.statementNo]);
    expect((await month(repA.id, "2026-10")).frozen).toBe(true);

    // T5: no new target in a frozen month (service and database).
    const cb = await calculateStatement(maker.auth, { repId: repB.id, month: "2026-11" }, meta);
    const sb = await submitStatement(maker.auth, cb.id, meta);
    await decide(checker.auth, sb.approvalId, "APPROVED", null, meta);
    expect(await fail(createTarget(mgr.auth, { repId: repB.id, month: "2026-11", salesTarget: "1", collectionTarget: "1" }, meta))).toMatch(/frozen/);
    expect(await sqlFail(`INSERT INTO "sales_targets" ("id","repId","periodStart","periodEnd","salesTarget","collectionTarget","createdById")
      VALUES ('t-frozen','${repB.id}','2026-11-01','2026-11-30',1,1,'${adminId}')`)).toMatch(/DMS_TARGET_FROZEN/);
    // Other months stay open.
    await createTarget(mgr.auth, { repId: repA.id, month: "2026-12", salesTarget: "1", collectionTarget: "1" }, meta);
  });

  it("T5: never deleted or truncated; rep and month never change; only sr:EDIT users write (database)", async () => {
    const t = await createTarget(mgr.auth, { repId: repA.id, month: "2027-01", salesTarget: "100", collectionTarget: "50" }, meta); // T6: a future month
    expect(await sqlFail(`DELETE FROM "sales_targets" WHERE "id" = '${t.id}'`)).toMatch(/DMS_TARGET_IMMUTABLE/);
    expect(await sqlFail(`TRUNCATE "sales_targets"`)).toMatch(/DMS_NO_TRUNCATE|truncate/i);
    expect(await sqlFail(`UPDATE "sales_targets" SET "repId" = '${repB.id}', "updatedById" = '${adminId}' WHERE "id" = '${t.id}'`)).toMatch(/DMS_TARGET_IMMUTABLE/);
    expect(await sqlFail(`UPDATE "sales_targets" SET "periodStart" = '2027-02-01', "periodEnd" = '2027-02-28', "updatedById" = '${adminId}' WHERE "id" = '${t.id}'`)).toMatch(/DMS_TARGET_IMMUTABLE/);
    expect(await sqlFail(`UPDATE "sales_targets" SET "salesTarget" = 5, "updatedById" = '${maker.user.id}' WHERE "id" = '${t.id}'`)).toMatch(/DMS_TARGET_INVALID/); // Accountant: no sr:EDIT
    expect(await sqlFail(`UPDATE "sales_targets" SET "salesTarget" = 5 WHERE "id" = '${t.id}'`)).toMatch(/DMS_TARGET_INVALID/); // no updater
    expect(await sqlFail(`INSERT INTO "sales_targets" ("id","repId","periodStart","periodEnd","salesTarget","collectionTarget")
      VALUES ('t-nouser','${repB.id}','2027-01-01','2027-01-31',1,1)`)).toMatch(/DMS_TARGET_INVALID/);
    expect(await sqlFail(`INSERT INTO "sales_targets" ("id","repId","periodStart","periodEnd","salesTarget","collectionTarget","createdById")
      VALUES ('t-mid','${repB.id}','2027-01-15','2027-02-14',1,1,'${adminId}')`)).toMatch(/sales_targets_month_(start|end)/);
    expect(await sqlFail(`INSERT INTO "sales_targets" ("id","repId","periodStart","periodEnd","salesTarget","collectionTarget","createdById")
      VALUES ('t-end','${repB.id}','2027-01-01','2027-01-30',1,1,'${adminId}')`)).toMatch(/sales_targets_month_end/);
    expect(await sqlFail(`INSERT INTO "sales_targets" ("id","repId","periodStart","periodEnd","salesTarget","collectionTarget","createdById")
      VALUES ('t-neg','${repB.id}','2027-01-01','2027-01-31',-1,1,'${adminId}')`)).toMatch(/sales_targets_amounts/);
    expect(await prisma.salesTarget.count()).toBe(1);
  });

  it("concurrency: an edit holding the statement row makes the approval wait; a statement posted while a change is open refuses it at commit", async () => {
    // (1) The month's statement is SUBMITTED. A target change share-locks the statement row; the approval waits for it.
    const t = await createTarget(mgr.auth, { repId: repA.id, month: "2026-10", salesTarget: "100", collectionTarget: "100" }, meta);
    const c = await calculateStatement(maker.auth, { repId: repA.id, month: "2026-10" }, meta);
    const s = await submitStatement(maker.auth, c.id, meta);
    let approved = false;
    let approval: Promise<unknown> | null = null;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`UPDATE "sales_targets" SET "salesTarget" = 200, "updatedById" = '${mgr.user.id}' WHERE "id" = '${t.id}'`);
      approval = decide(checker.auth, s.approvalId, "APPROVED", null, meta).then(() => { approved = true; });
      await sleep(800);
      expect(approved).toBe(false); // waiting for the target change
    }, { timeout: 20000 });
    await approval;
    expect(approved).toBe(true);
    expect((await prisma.salesTarget.findUniqueOrThrow({ where: { id: t.id } })).salesTarget.toFixed(2)).toBe("200.00");
    expect((await prisma.commissionStatement.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("POSTED");

    // (2) No statement exists yet when the change is written; it is calculated, submitted and posted meanwhile:
    //     the commit-time check refuses the change.
    const u = await createTarget(mgr.auth, { repId: repB.id, month: "2026-10", salesTarget: "100", collectionTarget: "100" }, meta);
    const open = prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`UPDATE "sales_targets" SET "salesTarget" = 300, "updatedById" = '${mgr.user.id}' WHERE "id" = '${u.id}'`);
      await postStatement(repB.id, "2026-10");
    }, { timeout: 30000 });
    expect(await fail(open)).toMatch(/DMS_TARGET_FROZEN/);
    expect((await prisma.salesTarget.findUniqueOrThrow({ where: { id: u.id } })).salesTarget.toFixed(2)).toBe("100.00");
  });

  it("concurrency: two creates for one month → one wins; two edits of one version → the second is refused, nothing lost", async () => {
    const body = { repId: repA.id, month: "2026-12", salesTarget: "10", collectionTarget: "10" };
    const results = await Promise.allSettled([createTarget(mgr.auth, body, meta), createTarget(mgr.auth, { ...body, salesTarget: "20" }, meta)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason?.message)).toMatch(/already exists/i);
    const t = await prisma.salesTarget.findFirstOrThrow({ where: { repId: repA.id } });
    const v = (await getTarget(t.id, null)).version;
    const edits = await Promise.allSettled([
      updateTarget(mgr.auth, t.id, { salesTarget: "30", expectedUpdatedAt: v }, meta),
      updateTarget(mgr.auth, t.id, { salesTarget: "40", expectedUpdatedAt: v }, meta),
    ]);
    expect(edits.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((edits.find((r) => r.status === "rejected") as PromiseRejectedResult).reason?.message)).toMatch(/changed by someone else/);
    expect(await prisma.auditLog.count({ where: { entity: "SalesTarget", entityId: t.id, action: "UPDATE" } })).toBe(1);
  });
});

describe("inactive reps (T8, U4) and audit (R12, T14)", () => {
  it("no new target for an inactive rep; its existing unfrozen target stays editable; history stays visible", async () => {
    const rep = await createRep(admin, { name: "Rahim", type: "SR", mobile: "01911000003" }, meta);
    const t = await createTarget(mgr.auth, { repId: rep.id, month: "2026-11", salesTarget: "100", collectionTarget: "0", note: "First" }, meta);
    await updateRep(admin, rep.id, { name: "Rahim", type: "SR", mobile: "01911000003", status: "INACTIVE", exitDate: "2026-12-15" }, meta); // P2: an exit date (Phase 5 Step 6b)
    expect(await fail(createTarget(mgr.auth, { repId: rep.id, month: "2026-12", salesTarget: "1", collectionTarget: "1" }, meta))).toMatch(/inactive/i);
    expect(await sqlFail(`INSERT INTO "sales_targets" ("id","repId","periodStart","periodEnd","salesTarget","collectionTarget","createdById")
      VALUES ('t-inactive','${rep.id}','2026-12-01','2026-12-31',1,1,'${adminId}')`)).toMatch(/DMS_TARGET_REP_INACTIVE/);
    await updateTarget(mgr.auth, t.id, { salesTarget: "150", expectedUpdatedAt: t.version }, meta); // U4
    const nov = await targetAchievementReport({ month: "2026-11", repId: rep.id }, null);
    expect(nov.rows.map((r) => [r.repStatus, r.salesTarget])).toEqual([["INACTIVE", "150.00"]]);
    expect((await targetAchievementReport({ month: "2026-12", repId: rep.id }, null)).rows).toEqual([]); // nothing that month

    const logs = await prisma.auditLog.findMany({ where: { entity: "SalesTarget", entityId: t.id }, orderBy: { createdAt: "asc" } });
    expect(logs.map((l) => l.action)).toEqual(["CREATE", "UPDATE"]);
    expect(logs[0].after).toMatchObject({ repId: rep.id, month: "2026-11", salesTarget: "100.00", collectionTarget: "0.00", note: "First" });
    expect(logs[1].before).toMatchObject({ salesTarget: "100.00", collectionTarget: "0.00", note: "First" });
    expect(logs[1].after).toMatchObject({ salesTarget: "150.00", collectionTarget: "0.00", note: "First" });
    expect(logs[1].userId).toBe(mgr.user.id);
  });

  it("T14: a refused frozen change leaves no audit entry", async () => {
    const t = await createTarget(mgr.auth, { repId: repA.id, month: "2026-10", salesTarget: "1", collectionTarget: "1" }, meta);
    await postStatement(repA.id, "2026-10");
    const before = await prisma.auditLog.count({ where: { entity: "SalesTarget" } });
    await fail(updateTarget(mgr.auth, t.id, { salesTarget: "2", expectedUpdatedAt: t.version }, meta));
    expect(await prisma.auditLog.count({ where: { entity: "SalesTarget" } })).toBe(before);
  });
});

describe("API: permissions, self-service scoping, validation, CSV export (T3, T7, T12, U3, U5)", () => {
  it("sr:EDIT sets and changes targets; the Accountant and viewers only read; nothing deletes", async () => {
    const body = { repId: repA.id, month: "2026-11", salesTarget: "1000", collectionTarget: "800" };
    expect((await call(createPost, "/api/v1/targets", maker, { method: "POST", body })).status).toBe(403); // Accountant: no sr:EDIT
    const viewer = await userWithCustomRole("SR_TARGET_VIEWER", [["sr", "VIEW"]]);
    expect((await call(createPost, "/api/v1/targets", viewer, { method: "POST", body })).status).toBe(403);
    const created = await call(createPost, "/api/v1/targets", mgr, { method: "POST", body });
    expect(created.status).toBe(200);
    const { id, version } = created.json.data as { id: string; version: string };
    expect((await call(createPost, "/api/v1/targets", mgr, { method: "POST", body })).status).toBe(409); // one per rep and month
    expect((await call(onePatch, `/api/v1/targets/${id}`, maker, { method: "PATCH", params: { id }, body: { salesTarget: "1", expectedUpdatedAt: version } })).status).toBe(403);
    const ok = await call(onePatch, `/api/v1/targets/${id}`, mgr, { method: "PATCH", params: { id }, body: { salesTarget: "1200", expectedUpdatedAt: version } });
    expect(ok.status).toBe(200);
    const stale = await call(onePatch, `/api/v1/targets/${id}`, mgr, { method: "PATCH", params: { id }, body: { salesTarget: "1300", expectedUpdatedAt: version } });
    expect(stale.status).toBe(409);
    for (const who of [maker, viewer, mgr]) expect((await call(listGet, "/api/v1/targets?month=2026-11", who)).status).toBe(200);
    const list = await call(listGet, "/api/v1/targets?month=2026-11", maker);
    const rows = (list.json.data as { rows: { repId: string; salesTarget: string | null }[] }).rows;
    expect(rows.find((r) => r.repId === repA.id)?.salesTarget).toBe("1200.00");
    expect(rows.find((r) => r.repId === repB.id)?.salesTarget).toBeNull(); // active rep without a target is listed
  });

  it("validation: amounts ≥ 0 with 2 decimals, whole months, no extra fields, at most 24 months per request", async () => {
    const bad = async (body: unknown) => (await call(createPost, "/api/v1/targets", mgr, { method: "POST", body })).status;
    expect(await bad({ repId: repA.id, month: "2026-11", salesTarget: "-1", collectionTarget: "0" })).toBe(422);
    expect(await bad({ repId: repA.id, month: "2026-11", salesTarget: "1.234", collectionTarget: "0" })).toBe(422);
    expect(await bad({ repId: repA.id, month: "2026-13", salesTarget: "1", collectionTarget: "0" })).toBe(422);
    expect(await bad({ repId: repA.id, month: "2026-11", salesTarget: "1", collectionTarget: "0", periodStart: "2026-11-15" })).toBe(422);
    const t = await createTarget(mgr.auth, { repId: repA.id, month: "2026-11", salesTarget: "1", collectionTarget: "1" }, meta);
    const p = await call(onePatch, `/api/v1/targets/${t.id}`, mgr, { method: "PATCH", params: { id: t.id }, body: { repId: repB.id, expectedUpdatedAt: t.version } });
    expect(p.status).toBe(422);
    expect((await call(listGet, "/api/v1/targets?from=2025-01&to=2026-12", mgr)).status).toBe(200); // 24 months
    expect((await call(listGet, "/api/v1/targets?from=2024-12&to=2026-12", mgr)).status).toBe(422); // 25 months
    expect((await call(exportGet, "/api/v1/targets/export?from=2024-12&to=2026-12", mgr)).status).toBe(422);
    // U5 limits requests only: a target may be set for any unfrozen month (T6).
    await createTarget(mgr.auth, { repId: repA.id, month: "2020-01", salesTarget: "1", collectionTarget: "1" }, meta);
    await createTarget(mgr.auth, { repId: repA.id, month: "2030-12", salesTarget: "1", collectionTarget: "1" }, meta);
  });

  it("an SR self-service account sees only its own targets and documents, read-only, and cannot export (T7)", async () => {
    await invoice("2026-10-02", "10");
    const mine = await createTarget(mgr.auth, { repId: repA.id, month: "2026-10", salesTarget: "500", collectionTarget: "0" }, meta);
    const theirs = await createTarget(mgr.auth, { repId: repB.id, month: "2026-10", salesTarget: "700", collectionTarget: "0" }, meta);
    const me = await userWithRole("SALES_REPRESENTATIVE");
    await setRepUser(admin, repA.id, { userId: me.user.id }, meta);
    const list = await call(listGet, "/api/v1/targets?month=2026-10", me);
    expect(list.status).toBe(200);
    expect((list.json.data as { rows: { repId: string; salesAchieved: string }[] }).rows.map((r) => [r.repId, r.salesAchieved])).toEqual([[repA.id, "1000.00"]]);
    expect(((await call(listGet, `/api/v1/targets?month=2026-10&repId=${repB.id}`, me)).json.data as { rows: unknown[] }).rows).toEqual([]);
    expect((await call(oneGet, `/api/v1/targets/${mine.id}`, me, { params: { id: mine.id } })).status).toBe(200);
    expect((await call(oneGet, `/api/v1/targets/${theirs.id}`, me, { params: { id: theirs.id } })).status).toBe(404);
    expect((await call(detailGet, `/api/v1/targets/detail?repId=${repA.id}&month=2026-10`, me)).status).toBe(200);
    expect((await call(detailGet, `/api/v1/targets/detail?repId=${repB.id}&month=2026-10`, me)).status).toBe(404);
    expect((await call(createPost, "/api/v1/targets", me, { method: "POST", body: { repId: repA.id, month: "2026-11", salesTarget: "1", collectionTarget: "1" } })).status).toBe(403);
    expect((await call(onePatch, `/api/v1/targets/${mine.id}`, me, { method: "PATCH", params: { id: mine.id }, body: { salesTarget: "9", expectedUpdatedAt: mine.version } })).status).toBe(403);
    expect((await call(exportGet, "/api/v1/targets/export?month=2026-10", me)).status).toBe(403); // role has no sr:EXPORT
    // Even given sr:EDIT and sr:EXPORT, a self-service account never writes, and its export holds only its own rep.
    const role = await prisma.role.findUniqueOrThrow({ where: { code: "SALES_REPRESENTATIVE" } });
    for (const action of ["EDIT", "EXPORT"] as const) {
      const perm = await prisma.permission.findFirstOrThrow({ where: { module: "sr", action } });
      await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: perm.id } });
    }
    expect((await call(createPost, "/api/v1/targets", me, { method: "POST", body: { repId: repA.id, month: "2026-11", salesTarget: "1", collectionTarget: "1" } })).status).toBe(403);
    const csv = await call(exportGet, "/api/v1/targets/export?month=2026-10", me);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain("Kamal");
    expect(csv.text).not.toContain("Jamal");
  });

  it("CSV export: scoped figures, injection-safe cells, audited with filters and row count but no data (U3)", async () => {
    const y = await createRep(admin, { name: "=HYPERLINK(\"x\")", type: "SR", mobile: "01911000004" }, meta);
    await createTarget(mgr.auth, { repId: y.id, month: "2026-10", salesTarget: "0", collectionTarget: "100" }, meta);
    await invoice("2026-10-02", "10");
    const res = await call(exportGet, "/api/v1/targets/export?month=2026-10&repType=SR", maker); // Accountant: sr:EXPORT
    expect(res.status).toBe(200);
    const lines = res.text.replace(/^\uFEFF/, "").trim().split("\r\n");
    expect(lines[0]).toBe("Month,SR/DSR code,SR/DSR name,Type,Status,Area,Supervisor,Sales target,Sales achieved,Sales %,Sales variance,Collection target,Collection achieved,Collection %,Collection variance,Frozen,Commission statement");
    expect(lines).toHaveLength(3); // two SRs (Kamal, the formula-named one); the DSR is filtered out
    expect(res.text).toContain(`"'=HYPERLINK(""x"")"`);
    expect(lines.find((l) => l.includes("Kamal"))).toContain(",1000.00,—,");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entity: "SalesTarget", action: "EXPORT" } });
    expect(log.userId).toBe(maker.user.id);
    expect(log.after).toEqual({ format: "CSV", rowCount: 2, filters: { from: "2026-10", to: "2026-10", repId: null, repType: "SR", areaId: null, supervisorId: null, repStatus: null } });
    expect(JSON.stringify(log.after)).not.toMatch(/Kamal|1000/);
  });
});

describe("db:verify (36 → 38)", () => {
  it("passes on targets written through the service and detects a disabled guard", async () => {
    await createTarget(mgr.auth, { repId: repA.id, month: "2026-10", salesTarget: "10", collectionTarget: "10" }, meta);
    const url = process.env.DATABASE_URL!;
    const ok = await runChecks(url);
    expect(ok.filter((r) => !r.ok)).toEqual([]);
    expect(ok.length).toBe(62); // + 1 Phase 6 attachment check + 2 Phase 6 reversal checks // + 9 Phase 5 Step 6 staff / salary checks + 2 Phase 5 Step 7 messaging checks + 8 Phase 5 Step 9 field-cash, assignment and opt-out checks + 1 Step 10a commission payment reversal check + 1 Phase 6 database role check
    await ownerDb.$executeRawUnsafe(`ALTER TABLE "sales_targets" DISABLE TRIGGER "sales_targets_guard"`);
    try {
      const failed = (await runChecks(url)).filter((r) => !r.ok);
      expect(failed.map((r) => r.name)).toEqual(["Targets are protected by the database: freeze, no delete or truncate, month and amount checks are in place"]);
      expect(failed[0].problems).toEqual(["trigger sales_targets_guard is missing or disabled on sales_targets"]);
    } finally {
      await ownerDb.$executeRawUnsafe(`ALTER TABLE "sales_targets" ENABLE TRIGGER "sales_targets_guard"`);
    }
  });
});
