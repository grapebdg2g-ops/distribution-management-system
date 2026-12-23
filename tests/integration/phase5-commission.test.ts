/**
 * Phase 5 Step 4 — commission (docs/PHASE5_PLAN.md M3, §4.1, §19 G1–G9): rules, statements, approval, posting,
 * payments, the allocation date (G8), self-service scoping and the database guards.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb, ownerTx } from "../owner-db";
import { createRep, setRepUser } from "@/server/modules/sr/service";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { createCustomer } from "@/server/modules/customers/service";
import { createSale, postSale } from "@/server/modules/sales/service";
import { allocateCustomerCredit, createCollection, reverseCollection } from "@/server/modules/sales/collections";
import { createSalesReturn, postSalesReturn } from "@/server/modules/sales/returns";
import { createFieldCollection, postFieldCollection } from "@/server/modules/sr/field-collections";
import { calculateStatement, createRule, getStatement, payCommission, submitStatement, updateRule } from "@/server/modules/sr/commission";
import { repBalance } from "@/server/modules/sr/ledger";
import { decide } from "@/server/modules/approvals/decide";
import { lockPeriod } from "@/server/modules/accounting/period";
import { postJournal, reverseJournal } from "@/server/posting/journal";
import { runChecks } from "../../scripts/verify-ledgers";
import { fundAccount, freshDb, makeSellable, meta, receiveStock, superAdmin, userWithCustomRole, userWithRole } from "../helpers";
import { call as rawCall } from "../http";
import { todayISO } from "@/lib/dates";
import type { AuthContext } from "@/server/auth/session";
import { GET as rulesGet, POST as rulesPost } from "@/app/api/v1/commission-rules/route";
import { PATCH as rulePatch } from "@/app/api/v1/commission-rules/[id]/route";
import { GET as stListGet, POST as stPost } from "@/app/api/v1/commission-statements/route";
import { GET as stGet } from "@/app/api/v1/commission-statements/[id]/route";
import { POST as stSubmit } from "@/app/api/v1/commission-statements/[id]/submit/route";
import { GET as payListGet, POST as payPost } from "@/app/api/v1/commission-payments/route";

type Who = { user: { id: string }; auth: AuthContext; token: string; csrf: string };

let keyN = 0;
const call: typeof rawCall = (route, path, who, o = {}) => rawCall(route, path, who, o.method && o.method !== "GET" ? { idempotencyKey: `c-${Date.now()}-${++keyN}`, ...o } : o);
const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error("expected a refusal"); };
const sqlFail = (sql: string) => fail(ownerTx((tx) => tx.$executeRawUnsafe(sql)));

let admin: AuthContext;
let cashId: string;
let soap: { id: string };
let repA: { id: string }; // SR
let repB: { id: string }; // DSR
let x: { id: string };
let maker: Who; // Accountant: calculates and submits
let checker: Who; // Accountant: approves
let ruleMgr: Who; // Sales Manager: sr:EDIT, manages rules

const owed = async (repId: string) => (await repBalance(prisma, repId, "COMMISSION_PAYABLE")).toFixed(2);
const invoice = async (date: string, qty: string, extra: Record<string, unknown> = {}) => {
  const s = await createSale(admin, { date, customerId: x.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty }], ...extra }, meta);
  await postSale(admin, s.id, {}, meta);
  return prisma.sale.findUniqueOrThrow({ where: { id: s.id }, include: { items: true } });
};
const rule = (body: Record<string, unknown>) => createRule(admin, { effectiveFrom: "2026-07-01", ...body }, meta);
/** Calculate, submit (maker) and approve (checker). */
const postStatement = async (repId: string, month: string) => {
  const c = await calculateStatement(maker.auth, { repId, month }, meta);
  const s = await submitStatement(maker.auth, c.id, meta);
  await decide(checker.auth, s.approvalId, "APPROVED", null, meta);
  return getStatement(c.id);
};
const lines = (st: Awaited<ReturnType<typeof getStatement>>) => st.lines.map((l) => [l.sale.invoiceNo, l.date.toISOString().slice(0, 10), l.base.toFixed(2), l.rate.toString(), l.amount.toFixed(2), l.priorPeriod]);

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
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
  ruleMgr = await userWithRole("SALES_MANAGER");
});

describe("§4.1 worked example (C1, B5, B6) with clawback in the next statement (G2, G4)", () => {
  it("each invoice's rep earns on what was collected for it; the return is clawed back next month; posted statements never change", async () => {
    await rule({ repId: repA.id, rate: "2" });
    await rule({ repId: repB.id, rate: "1.5" }); // B is a DSR: DSRs earn (B5)
    const inv1 = await invoice("2026-09-10", "200"); // ৳20,000, rep A
    await setCustomerRep(admin, x.id, { repId: repB.id, reason: "Route change" }, meta);
    const inv2 = await invoice("2026-10-05", "150"); // ৳15,000, rep B
    expect([inv1.salesRepId, inv2.salesRepId]).toEqual([repA.id, repB.id]);
    const entry = await userWithRole("ACCOUNTANT");
    const fc = await createFieldCollection(entry.auth, { date: "2026-10-11", customerId: x.id, amount: "25000" }, meta);
    await postFieldCollection(maker.auth, fc.id, meta);

    const a = await postStatement(repA.id, "2026-10");
    expect(lines(a)).toEqual([[inv1.invoiceNo, "2026-10-11", "20000.00", "2", "400.00", false]]);
    expect(a.amount.toFixed(2)).toBe("400.00");
    const b = await postStatement(repB.id, "2026-10");
    expect(lines(b)).toEqual([[inv2.invoiceNo, "2026-10-11", "5000.00", "1.5", "75.00", false]]);
    expect([await owed(repA.id), await owed(repB.id)]).toEqual(["400.00", "75.00"]);

    // Journals: Dr 6800 / Cr 2300 (rep), dated the month's last day, source COMMISSION, approval recorded.
    const je = await prisma.journalEntry.findUniqueOrThrow({ where: { id: a.journalEntry!.id }, include: { lines: { include: { account: true } } } });
    expect(je).toMatchObject({ source: "COMMISSION", sourceId: a.id, approvalRequestId: a.approvalId });
    expect(je.date.toISOString().slice(0, 10)).toBe("2026-10-31");
    expect(je.lines.map((l) => [l.account.code, l.debit.toFixed(2), l.credit.toFixed(2), l.salesRepId]).sort()).toEqual([
      ["2300", "0.00", "400.00", repA.id], ["6800", "400.00", "0.00", null],
    ]);

    // Return on INV-1 (fully paid) in November takes back ৳2,000 of collected goods value: A's November statement.
    const rt = await createSalesReturn(admin, { date: "2026-11-03", saleId: inv1.id, items: [{ saleItemId: inv1.items[0].id, qty: "20" }] }, meta);
    await postSalesReturn(admin, rt.id, {}, meta);
    const before = await prisma.commissionStatement.findUniqueOrThrow({ where: { id: a.id }, include: { lines: true, events: true } });
    const a2 = await postStatement(repA.id, "2026-11");
    expect(lines(a2)).toEqual([[inv1.invoiceNo, "2026-11-03", "-2000.00", "2", "-40.00", false]]);
    expect(await owed(repA.id)).toBe("360.00");
    const mirror = await prisma.journalEntry.findUniqueOrThrow({ where: { id: a2.journalEntry!.id }, include: { lines: { include: { account: true } } } });
    expect(mirror.lines.map((l) => [l.account.code, l.debit.toFixed(2), l.credit.toFixed(2)]).sort()).toEqual([["2300", "40.00", "0.00"], ["6800", "0.00", "40.00"]]);
    expect(await prisma.commissionStatement.findUniqueOrThrow({ where: { id: a.id }, include: { lines: true, events: true } })).toEqual(before);
    // B's November: nothing new.
    const b2 = await calculateStatement(maker.auth, { repId: repB.id, month: "2026-11" }, meta);
    expect([b2.lines, b2.amount]).toEqual([0, "0.00"]);
  });
});

describe("the base (G1, G2, G3, G9)", () => {
  beforeEach(async () => { await rule({ repType: "SR", rate: "2.5" }); });

  it("goods value only: delivery charge is never commissioned and payments cover goods first", async () => {
    const s = await invoice("2026-10-02", "10", { deliveryCharge: "50" }); // goods 1,000 + delivery 50
    await createCollection(admin, { date: "2026-10-03", customerId: x.id, moneyAccountId: cashId, amount: "1050" }, meta);
    const st = await postStatement(repA.id, "2026-10");
    expect(lines(st)).toEqual([[s.invoiceNo, "2026-10-03", "1000.00", "2.5", "25.00", false]]);
  });

  it("G2 example: ৳1,000, ৳500 paid, ৳200 returned to the account, ৳300 paid later → ৳800", async () => {
    const s = await invoice("2026-10-02", "10");
    await createCollection(admin, { date: "2026-10-03", customerId: x.id, moneyAccountId: cashId, amount: "500" }, meta);
    const rt = await createSalesReturn(admin, { date: "2026-10-04", saleId: s.id, items: [{ saleItemId: s.items[0].id, qty: "2" }] }, meta);
    await postSalesReturn(admin, rt.id, {}, meta);
    await createCollection(admin, { date: "2026-10-05", customerId: x.id, moneyAccountId: cashId, amount: "300" }, meta);
    const st = await postStatement(repA.id, "2026-10");
    expect(lines(st)).toEqual([
      [s.invoiceNo, "2026-10-03", "500.00", "2.5", "12.50", false],
      [s.invoiceNo, "2026-10-05", "300.00", "2.5", "7.50", false],
    ]);
    expect(st.base.toFixed(2)).toBe("800.00");
  });

  it("G3: each event uses the rate in force on its date; G9: half-up rounding per line, statement = Σ lines", async () => {
    await ownerDb.commissionRule.deleteMany({}).catch(() => undefined); // refused by the guard: rules are never deleted
    expect(await prisma.commissionRule.count()).toBe(1);
    const own = await rule({ repId: repA.id, rate: "1.25", effectiveFrom: "2026-10-01", effectiveTo: "2026-10-09" });
    await rule({ repId: repA.id, rate: "3", effectiveFrom: "2026-10-10" });
    const s = await invoice("2026-10-02", "30"); // ৳3,000
    await createCollection(admin, { date: "2026-10-05", customerId: x.id, moneyAccountId: cashId, amount: "0.6" }, meta); // 0.6 × 1.25% = 0.0075 → 0.01
    await createCollection(admin, { date: "2026-10-12", customerId: x.id, moneyAccountId: cashId, amount: "1000" }, meta);
    const st = await postStatement(repA.id, "2026-10");
    expect(lines(st)).toEqual([
      [s.invoiceNo, "2026-10-05", "0.60", "1.25", "0.01", false],
      [s.invoiceNo, "2026-10-12", "1000.00", "3", "30.00", false],
    ]);
    expect(st.amount.toFixed(2)).toBe("30.01");
    expect(st.lines[0].ruleId).toBe(own.id);
  });

  it("collection reversal in a later month is a clawback at that month's rate; a back-dated event is a prior-period line", async () => {
    const s = await invoice("2026-09-02", "10");
    const c = await createCollection(admin, { date: "2026-09-03", customerId: x.id, moneyAccountId: cashId, amount: "1000" }, meta);
    await postStatement(repA.id, "2026-09");
    expect(await owed(repA.id)).toBe("25.00");
    await reverseCollection(admin, c.id, { date: "2026-10-04", reason: "Cheque bounced" }, meta);
    // A back-dated collection for September, entered after September's statement posted.
    const s2 = await invoice("2026-09-20", "4");
    await createCollection(admin, { date: "2026-09-21", customerId: x.id, moneyAccountId: cashId, amount: "400", saleIds: [s2.id], onlyChosen: true }, meta);
    const st = await postStatement(repA.id, "2026-10");
    expect(lines(st)).toEqual([
      [s2.invoiceNo, "2026-09-21", "400.00", "2.5", "10.00", true],
      [s.invoiceNo, "2026-10-04", "-1000.00", "2.5", "-25.00", false],
    ].sort((p, q) => String(p[1]).localeCompare(String(q[1]))));
    expect(await owed(repA.id)).toBe("10.00");
  });
});

describe("G4, G5: order, month end, missing rules", () => {
  it("refuses a month not ended, a month before the latest statement, a second open statement and missing rules", async () => {
    const thisMonth = todayISO().slice(0, 7);
    expect(await fail(calculateStatement(maker.auth, { repId: repA.id, month: thisMonth }, meta))).toMatch(/after the month has ended/);
    const s = await invoice("2026-10-02", "10");
    await createCollection(admin, { date: "2026-10-03", customerId: x.id, moneyAccountId: cashId, amount: "1000" }, meta);
    // G5: no rule for 03-10 → refused, naming the rep and the date.
    expect(await fail(calculateStatement(maker.auth, { repId: repA.id, month: "2026-10" }, meta))).toMatch(/No commission rule for Kamal .*2026-10-03/);
    await rule({ repType: "SR", rate: "2" });
    await calculateStatement(maker.auth, { repId: repA.id, month: "2026-10" }, meta);
    expect(await fail(calculateStatement(maker.auth, { repId: repA.id, month: "2026-11" }, meta))).toMatch(/not posted yet/);
    expect(await fail(calculateStatement(maker.auth, { repId: repA.id, month: "2026-09" }, meta))).toMatch(/month order/);
    expect(s.id).toBeTruthy();
    // The database refuses the same (direct SQL).
    expect(await sqlFail(`INSERT INTO "commission_statements" ("id","statementNo","repId","month","periodEnd","status","base","amount","createdById","calculatedById") VALUES ('x1','CMS-X','${repA.id}','2026-09-01','2026-09-30','DRAFT',0,0,'${maker.user.id}','${maker.user.id}')`)).toMatch(/later|order|month|one_open|duplicate/i);
    expect(await sqlFail(`INSERT INTO "commission_statements" ("id","statementNo","repId","month","periodEnd","status","base","amount","createdById","calculatedById") VALUES ('x2','CMS-Y','${repB.id}','${thisMonth}-01',(date_trunc('month', '${thisMonth}-01'::date) + interval '1 month - 1 day')::date,'DRAFT',0,0,'${maker.user.id}','${maker.user.id}')`)).toMatch(/ended|month/i);
  });

  it("posting into a locked period is refused (no D8 fallback); recalculation picks up new events while in draft", async () => {
    await rule({ repType: "SR", rate: "2" });
    await invoice("2026-10-02", "10");
    await createCollection(admin, { date: "2026-10-03", customerId: x.id, moneyAccountId: cashId, amount: "500" }, meta);
    const c = await calculateStatement(maker.auth, { repId: repA.id, month: "2026-10" }, meta);
    expect(c.amount).toBe("10.00");
    await createCollection(admin, { date: "2026-10-20", customerId: x.id, moneyAccountId: cashId, amount: "500" }, meta);
    const r = await calculateStatement(maker.auth, { repId: repA.id, month: "2026-10" }, meta);
    expect([r.id, r.amount]).toEqual([c.id, "20.00"]);
    expect(await prisma.auditLog.count({ where: { entityId: c.id, action: "RECALCULATE" } })).toBe(1);
    const s = await submitStatement(maker.auth, c.id, meta);
    const fy = await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } });
    await lockPeriod(admin, fy.id, { lockedThrough: "2026-10-31" }, meta);
    expect(await fail(decide(checker.auth, s.approvalId, "APPROVED", null, meta))).toMatch(/lock/i);
    expect((await prisma.commissionStatement.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("SUBMITTED");
  });
});

describe("G7: maker-checker, permissions, rejection", () => {
  beforeEach(async () => {
    await rule({ repType: "SR", rate: "2" });
    await invoice("2026-10-02", "10");
    await createCollection(admin, { date: "2026-10-03", customerId: x.id, moneyAccountId: cashId, amount: "1000" }, meta);
  });

  it("the submitter cannot approve; approval needs sr:APPROVE and accounting:APPROVE; rejection returns to draft", async () => {
    const c = await calculateStatement(maker.auth, { repId: repA.id, month: "2026-10" }, meta);
    const s = await submitStatement(maker.auth, c.id, meta);
    expect(await fail(decide(maker.auth, s.approvalId, "APPROVED", null, meta))).toMatch(/own/i);
    const srOnly = await userWithCustomRole("SR_APPROVER_ONLY", [["sr", "VIEW"], ["sr", "APPROVE"], ["approvals", "VIEW"], ["approvals", "APPROVE"]]);
    expect(await fail(decide(srOnly.auth, s.approvalId, "APPROVED", null, meta))).toMatch(/permission|not allowed|cannot/i);
    expect(await fail(calculateStatement(maker.auth, { repId: repA.id, month: "2026-10" }, meta))).toMatch(/submitted/);
    await decide(checker.auth, s.approvalId, "REJECTED", "Recheck the October collections", meta);
    const back = await prisma.commissionStatement.findUniqueOrThrow({ where: { id: c.id } });
    expect([back.status, back.approvalId, back.submittedById]).toEqual(["DRAFT", null, null]);
    expect(await prisma.journalEntry.count({ where: { source: "COMMISSION" } })).toBe(0);
    // Resubmitted by the checker: now the maker approves.
    const s2 = await submitStatement(checker.auth, c.id, meta);
    await decide(maker.auth, s2.approvalId, "APPROVED", null, meta);
    const posted = await prisma.commissionStatement.findUniqueOrThrow({ where: { id: c.id } });
    expect([posted.status, posted.decidedById, posted.submittedById]).toEqual(["POSTED", maker.user.id, checker.user.id]);
    expect(await prisma.auditLog.findMany({ where: { entityId: c.id, entity: "CommissionStatement" }, select: { action: true }, orderBy: { createdAt: "asc" } })).toEqual(
      ["CALCULATE", "REQUEST_APPROVAL", "SUBMIT", "REJECT", "REJECT", "REQUEST_APPROVAL", "SUBMIT", "APPROVE", "POST"].map((action) => ({ action })),
    );
  });

  it("API permissions: rules need sr:EDIT, calculate / submit / pay need sr:POST, SR self-service sees only its own statements", async () => {
    const viewer = await userWithCustomRole("SR_VIEWER", [["sr", "VIEW"]]);
    const body = { repType: "DSR", rate: "1", effectiveFrom: "2026-07-01" };
    expect((await call(rulesPost, "/api/v1/commission-rules", maker, { method: "POST", body })).status).toBe(403); // Accountant: no sr:EDIT
    const created = await call(rulesPost, "/api/v1/commission-rules", ruleMgr, { method: "POST", body });
    expect(created.status).toBe(200);
    expect((await call(stPost, "/api/v1/commission-statements", viewer, { method: "POST", body: { repId: repA.id, month: "2026-10" } })).status).toBe(403);
    const calc = await call(stPost, "/api/v1/commission-statements", ruleMgr, { method: "POST", body: { repId: repA.id, month: "2026-10" } });
    expect(calc.status).toBe(200);
    const id = (calc.json.data as { id: string }).id;
    expect((await call(stSubmit, `/api/v1/commission-statements/${id}/submit`, viewer, { method: "POST", params: { id } })).status).toBe(403);
    expect((await call(stSubmit, `/api/v1/commission-statements/${id}/submit`, ruleMgr, { method: "POST", params: { id } })).status).toBe(200);
    // Sales Manager lacks accounting:APPROVE; the Accountant approves.
    const st = await prisma.commissionStatement.findUniqueOrThrow({ where: { id } });
    await decide(checker.auth, st.approvalId!, "APPROVED", null, meta);

    // Self-service: Kamal sees his statement and payments, not Jamal's, and cannot see rules or calculate.
    const me = await userWithRole("SALES_REPRESENTATIVE");
    await setRepUser(admin, repA.id, { userId: me.user.id }, meta);
    const list = await call(stListGet, "/api/v1/commission-statements", me);
    expect(list.status).toBe(200);
    expect((list.json.data as { rows: { id: string }[] }).rows.map((r) => r.id)).toEqual([id]);
    expect((await call(stGet, `/api/v1/commission-statements/${id}`, me, { params: { id } })).status).toBe(200);
    expect((await call(rulesGet, "/api/v1/commission-rules", me)).status).toBe(403);
    expect((await call(payListGet, "/api/v1/commission-payments", me)).status).toBe(200);
    await rule({ repType: "DSR", rate: "1", effectiveFrom: "2026-07-01" }).catch(() => undefined);
    await setCustomerRep(admin, x.id, { repId: repB.id, reason: "Route change" }, meta);
    await invoice("2026-10-06", "5");
    await createCollection(admin, { date: "2026-10-07", customerId: x.id, moneyAccountId: cashId, amount: "500" }, meta);
    const other = await calculateStatement(maker.auth, { repId: repB.id, month: "2026-10" }, meta);
    expect((await call(stGet, `/api/v1/commission-statements/${other.id}`, me, { params: { id: other.id } })).status).toBe(404);
    const mine = await call(stListGet, `/api/v1/commission-statements?repId=${repB.id}`, me);
    expect((mine.json.data as { rows: unknown[] }).rows).toEqual([]);
  });
});

describe("G6: rules", () => {
  it("no overlap per rep or per type default; a used rule is only ended, once, not before its last used date; never deleted", async () => {
    const r1 = await rule({ repId: repA.id, rate: "2" });
    expect(await fail(rule({ repId: repA.id, rate: "3", effectiveFrom: "2026-12-01" }))).toMatch(/covers part of this period/);
    await rule({ repType: "SR", rate: "1" }); // a type default may coexist with a rep's own rule
    expect(await fail(rule({ repType: "SR", rate: "1.5", effectiveFrom: "2026-09-01" }))).toMatch(/covers part/);
    await invoice("2026-10-02", "10");
    await createCollection(admin, { date: "2026-10-15", customerId: x.id, moneyAccountId: cashId, amount: "1000" }, meta);
    await postStatement(repA.id, "2026-10");
    expect(await fail(updateRule(admin, r1.id, { rate: "5" }, meta))).toMatch(/never change\. End it/);
    expect(await fail(updateRule(admin, r1.id, { effectiveTo: "2026-10-14" }, meta))).toMatch(/2026-10-15|15-10-2026|last/);
    await updateRule(admin, r1.id, { effectiveTo: "2026-10-31" }, meta);
    expect(await fail(updateRule(admin, r1.id, { effectiveTo: "2026-11-30" }, meta))).toMatch(/already been ended/);
    await rule({ repId: repA.id, rate: "2.5", effectiveFrom: "2026-11-01" });
    // Direct SQL: no edit of a used rule, no delete, no overlap, rate within 0–100.
    expect(await sqlFail(`UPDATE "commission_rules" SET "rate" = 9 WHERE "id" = '${r1.id}'`)).toMatch(/commission rule|used/i);
    expect(await sqlFail(`DELETE FROM "commission_rules" WHERE "id" = '${r1.id}'`)).toMatch(/never deleted|delete/i);
    expect(await sqlFail(`INSERT INTO "commission_rules" ("id","repId","basis","rate","effectiveFrom","createdById") VALUES ('r9','${repA.id}','NET_COLLECTED_SALES',1,'2026-11-15','${admin.user.id}')`)).toMatch(/DMS_COMMISSION_OVERLAP/);
    expect(await sqlFail(`INSERT INTO "commission_rules" ("id","repType","basis","rate","effectiveFrom","createdById") VALUES ('r8','DSR','NET_COLLECTED_SALES',101,'2026-07-01','${admin.user.id}')`)).toMatch(/rate|check/i);
    expect(await prisma.auditLog.count({ where: { entity: "CommissionRule" } })).toBe(4);
  });

  it("a rep's own rule cannot be added over dates already calculated with another rule; a stale draft is not submitted", async () => {
    await rule({ repType: "SR", rate: "2" });
    await invoice("2026-10-02", "10");
    await createCollection(admin, { date: "2026-10-15", customerId: x.id, moneyAccountId: cashId, amount: "1000" }, meta);
    await postStatement(repA.id, "2026-10");
    expect(await fail(rule({ repId: repA.id, rate: "5", effectiveFrom: "2026-10-01" }))).toMatch(/already used another rule/);
    await rule({ repId: repA.id, rate: "5", effectiveFrom: "2026-10-16", effectiveTo: "2026-10-31" }); // after the last calculated date
    // A draft calculated before a rule change is refused at submission until it is recalculated.
    await invoice("2026-11-02", "5");
    await createCollection(admin, { date: "2026-11-20", customerId: x.id, moneyAccountId: cashId, amount: "500" }, meta);
    const d = await calculateStatement(maker.auth, { repId: repA.id, month: "2026-11" }, meta);
    expect(d.amount).toBe("10.00"); // the SR default
    await rule({ repId: repA.id, rate: "4", effectiveFrom: "2026-11-01" }); // draft lines do not block a new rule
    expect(await fail(submitStatement(maker.auth, d.id, meta))).toMatch(/recalculate/);
    expect((await calculateStatement(maker.auth, { repId: repA.id, month: "2026-11" }, meta)).amount).toBe("20.00");
    await submitStatement(maker.auth, d.id, meta);
  });

  it("an unused rule may be corrected (audited); PATCH needs sr:EDIT", async () => {
    const r = await rule({ repId: repA.id, rate: "2" });
    expect((await call(rulePatch, `/api/v1/commission-rules/${r.id}`, maker, { method: "PATCH", params: { id: r.id }, body: { rate: "2.25" } })).status).toBe(403);
    expect((await call(rulePatch, `/api/v1/commission-rules/${r.id}`, ruleMgr, { method: "PATCH", params: { id: r.id }, body: { rate: "2.25" } })).status).toBe(200);
    expect((await prisma.commissionRule.findUniqueOrThrow({ where: { id: r.id } })).rate.toString()).toBe("2.25");
  });
});

describe("payments (G7)", () => {
  beforeEach(async () => {
    await rule({ repType: "SR", rate: "2" });
    await invoice("2026-10-02", "10");
    await createCollection(admin, { date: "2026-10-03", customerId: x.id, moneyAccountId: cashId, amount: "1000" }, meta);
    await postStatement(repA.id, "2026-10"); // ৳20 owed
  });

  it("part payments, never above the rep's Commission Payable (service and database), journal Dr 2300 / Cr cash", async () => {
    const p = await payCommission(maker.auth, { date: "2026-11-02", repId: repA.id, moneyAccountId: cashId, amount: "15" }, meta);
    expect(p.paymentNo).toMatch(/^CMP/);
    expect(await owed(repA.id)).toBe("5.00");
    expect(await fail(payCommission(maker.auth, { date: "2026-11-02", repId: repA.id, moneyAccountId: cashId, amount: "5.01" }, meta))).toMatch(/is owed ৳ ?5\.00/);
    const row = await prisma.commissionPayment.findUniqueOrThrow({ where: { id: p.id }, include: { journalEntry: { include: { lines: { include: { account: true } } } } } });
    expect(row.journalEntry.source).toBe("COMMISSION_PAYMENT");
    expect(row.journalEntry.lines.map((l) => [l.account.code, l.debit.toFixed(2), l.credit.toFixed(2), l.salesRepId]).sort((a, b) => a[0]!.localeCompare(b[0]!))).toEqual([
      [row.journalEntry.lines.find((l) => l.credit.gt(0))!.account.code, "0.00", "15.00", null], ["2300", "15.00", "0.00", repA.id],
    ].sort((a, b) => a[0]!.localeCompare(b[0]!)));
    // The API needs sr:POST.
    const viewer = await userWithCustomRole("SR_VIEWER2", [["sr", "VIEW"]]);
    expect((await call(payPost, "/api/v1/commission-payments", viewer, { method: "POST", body: { date: "2026-11-02", repId: repA.id, moneyAccountId: cashId, amount: "1" } })).status).toBe(403);
    // A raw reversal without the reversal document is refused (Step 10a: phase5-commission-payment-reversals.test.ts).
    expect(await fail(withTx((tx) => reverseJournal(tx, row.journalEntryId, { userId: admin.user.id, date: "2026-11-03", reason: "x" } as never)))).toMatch(/commission/i);
  });

  it("direct SQL cannot forge a payment above the payable or without a matching journal", async () => {
    expect(await sqlFail(`INSERT INTO "commission_payments" ("id","paymentNo","date","repId","moneyAccountId","amount","createdById","journalEntryId") VALUES ('p1','CMP-X','2026-11-02','${repA.id}','${cashId}',1,'${maker.user.id}',(SELECT "id" FROM "journal_entries" LIMIT 1))`)).toMatch(/commission payment|journal/i);
  });
});

describe("statements: database guards", () => {
  it("a posted statement and its lines and events are immutable; no delete; no forged posting", async () => {
    await rule({ repType: "SR", rate: "2" });
    await invoice("2026-10-02", "10");
    await createCollection(admin, { date: "2026-10-03", customerId: x.id, moneyAccountId: cashId, amount: "1000" }, meta);
    const st = await postStatement(repA.id, "2026-10");
    expect(await sqlFail(`UPDATE "commission_statements" SET "amount" = 999 WHERE "id" = '${st.id}'`)).toMatch(/posted|statement/i);
    expect(await sqlFail(`DELETE FROM "commission_statements" WHERE "id" = '${st.id}'`)).toMatch(/delete|statement/i);
    expect(await sqlFail(`UPDATE "commission_statement_lines" SET "base" = 1, "amount" = 0.02 WHERE "statementId" = '${st.id}'`)).toMatch(/statement/i);
    expect(await sqlFail(`DELETE FROM "commission_statement_events" WHERE "statementId" = '${st.id}'`)).toMatch(/statement/i);
    expect(await sqlFail(`TRUNCATE "commission_statements" CASCADE`)).toMatch(/truncate/i);
    // A raw reversal of a statement's journal is refused (corrections come through the next statement).
    expect(await fail(withTx((tx) => reverseJournal(tx, st.journalEntry!.id, { userId: admin.user.id, date: "2026-11-03", reason: "x" } as never)))).toMatch(/commission/i);

    // A draft cannot be pushed to POSTED or SUBMITTED by SQL.
    await invoice("2026-11-02", "5");
    await createCollection(admin, { date: "2026-11-03", customerId: x.id, moneyAccountId: cashId, amount: "500" }, meta);
    const d = await calculateStatement(maker.auth, { repId: repA.id, month: "2026-11" }, meta);
    expect(await sqlFail(`UPDATE "commission_statements" SET "status" = 'POSTED' WHERE "id" = '${d.id}'`)).toMatch(/approv|statement/i);
    expect(await sqlFail(`UPDATE "commission_statements" SET "status" = 'SUBMITTED', "submittedById" = '${maker.user.id}' WHERE "id" = '${d.id}'`)).toMatch(/approv|request|statement/i);
    // Lines must match the rule in force and the rounding.
    expect(await sqlFail(`UPDATE "commission_statement_lines" SET "amount" = "amount" + 1 WHERE "statementId" = '${d.id}'`)).toMatch(/statement|amount|check/i);
  });
});

describe("G8: allocation date", () => {
  it("a collection's allocations carry its date; a later credit allocation is dated the day it is applied; a legacy empty date uses the collection's date", async () => {
    await rule({ repType: "SR", rate: "2" });
    const s1 = await invoice("2026-10-02", "10");
    const c = await createCollection(admin, { date: "2026-10-03", customerId: x.id, moneyAccountId: cashId, amount: "1500" }, meta); // ৳500 left as credit
    const a1 = await prisma.salesPaymentAllocation.findFirstOrThrow({ where: { paymentId: c.id, saleId: s1.id } });
    expect(a1.allocatedOn!.toISOString().slice(0, 10)).toBe("2026-10-03");
    const s2 = await invoice("2026-10-20", "5");
    await allocateCustomerCredit(admin, x.id, {}, meta);
    const a2 = await prisma.salesPaymentAllocation.findFirstOrThrow({ where: { paymentId: c.id, saleId: s2.id } });
    expect(a2.allocatedOn!.toISOString().slice(0, 10)).toBe(todayISO());
    // A date outside [collection date, today] is refused by the database.
    expect(await sqlFail(`INSERT INTO "sales_payment_allocations" ("id","paymentId","saleId","amount","allocatedOn") VALUES ('al1','${c.id}','${s2.id}',1,'2026-10-01')`)).toMatch(/allocation|date/i);

    // Simulate a legacy row (before the column existed): its date is the collection's date.
    await ownerTx(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "sales_payment_allocations" DISABLE TRIGGER "sales_payment_allocations_immutable"`);
      await tx.$executeRawUnsafe(`UPDATE "sales_payment_allocations" SET "allocatedOn" = NULL WHERE "paymentId" = '${c.id}' AND "saleId" = '${s1.id}'`);
      await tx.$executeRawUnsafe(`ALTER TABLE "sales_payment_allocations" ENABLE TRIGGER "sales_payment_allocations_immutable"`);
    });
    const st = await calculateStatement(maker.auth, { repId: repA.id, month: "2026-10" }, meta);
    const full = await getStatement(st.id);
    expect(lines(full)).toEqual([[s1.invoiceNo, "2026-10-03", "1000.00", "2", "20.00", false]]); // the credit allocation is dated today (December)
  });
});

describe("db:verify (Step 4 checks)", () => {
  it("passes on statements and payments made by the services and names forged states", async () => {
    await rule({ repId: repA.id, rate: "2" });
    const s = await invoice("2026-09-10", "20");
    const c = await createCollection(admin, { date: "2026-09-11", customerId: x.id, moneyAccountId: cashId, amount: "2000" }, meta);
    await postStatement(repA.id, "2026-09");
    await reverseCollection(admin, c.id, { date: "2026-10-02", reason: "Cheque bounced" }, meta);
    await createCollection(admin, { date: "2026-10-05", customerId: x.id, moneyAccountId: cashId, amount: "1500" }, meta);
    const rt = await createSalesReturn(admin, { date: "2026-10-06", saleId: s.id, items: [{ saleItemId: s.items[0].id, qty: "10" }] }, meta);
    await postSalesReturn(admin, rt.id, {}, meta);
    const oct = await postStatement(repA.id, "2026-10"); // −2000 + 1000 = −1000 base → −20
    expect(oct.amount.toFixed(2)).toBe("-20.00");
    expect(await owed(repA.id)).toBe("20.00");
    await payCommission(maker.auth, { date: "2026-11-02", repId: repA.id, moneyAccountId: cashId, amount: "20" }, meta);
    const ok = await runChecks(process.env.DATABASE_URL!);
    expect(ok.filter((r) => !r.ok)).toEqual([]);

    // Forge a line (amount and statement total moved together) as the table owner would: db:verify names it.
    const line = await prisma.commissionStatementLine.findFirstOrThrow({ where: { statementId: oct.id } });
    await ownerDb.$transaction([
      ownerDb.$executeRawUnsafe(`ALTER TABLE "commission_statement_lines" DISABLE TRIGGER USER`),
      ownerDb.$executeRaw`UPDATE "commission_statement_lines" SET "base" = "base" + 100, "amount" = round(("base" + 100) * "rate" / 100, 2) WHERE "id" = ${line.id}`,
      ownerDb.$executeRawUnsafe(`ALTER TABLE "commission_statement_lines" ENABLE TRIGGER USER`),
    ]);
    const bad = (await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok);
    expect(bad.map((r) => r.name)).toEqual([
      "Commission statements equal the sum of their lines; each line uses its rule's rate for a date the rule covers, rounded half up",
      "Posted commission statements recompute exactly from the collections, reversals and returns they counted",
    ]);
    expect(bad[1].problems[0]).toMatch(new RegExp(`${s.invoiceNo} on 2026-10-0\\d: posted statements count`));
  });

  it("a commission journal outside the commission documents is reported", async () => {
    await withTx((tx) => postJournal(tx, {
      date: "2026-11-30", source: "COMMISSION", narration: "plain test journal", userId: admin.user.id,
      lines: [{ account: { key: "COMMISSION_EXPENSE" }, debit: "10", salesRepId: repA.id }, { account: { key: "COMMISSION_PAYABLE" }, credit: "10", salesRepId: repA.id }],
    }));
    const bad = (await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok);
    expect(bad.map((r) => r.name)).toEqual(["Commission Payable (2300) per SR / DSR equals posted statements − payments + payment reversals − posted offsets + offset reversals"]);
    expect(bad[0].problems.join("\n")).toMatch(/without a commission document/);
  });
});

describe("G2 correction (17-12-2026): F = cash refunds only, value = max(0, min(A − F, N − C))", () => {
  beforeEach(async () => { await rule({ repType: "SR", rate: "2.5" }); });
  const ret = async (s: Awaited<ReturnType<typeof invoice>>, date: string, qty: string, refund: boolean) => {
    const r = await createSalesReturn(admin, { date, saleId: s.id, items: [{ saleItemId: s.items[0].id, qty }], ...(refund ? { refundAccountId: cashId } : {}) }, meta);
    await postSalesReturn(admin, r.id, {}, meta);
    return prisma.salesReturn.findUniqueOrThrow({ where: { id: r.id } });
  };
  const pay = (date: string, amount: string) => createCollection(admin, { date, customerId: x.id, moneyAccountId: cashId, amount }, meta);

  it("AR-only return (even with a refund account chosen while money is still owed): F stays 0, base ৳800", async () => {
    const s = await invoice("2026-10-02", "10");
    await pay("2026-10-03", "500");
    const r = await ret(s, "2026-10-04", "2", true); // ৳500 still owed: the ৳200 credit reduces it, nothing is refunded
    expect([r.total.toFixed(2), r.refundAmount.toFixed(2)]).toEqual(["200.00", "0.00"]);
    await pay("2026-10-05", "300");
    const st = await postStatement(repA.id, "2026-10");
    expect(lines(st)).toEqual([[s.invoiceNo, "2026-10-03", "500.00", "2.5", "12.50", false], [s.invoiceNo, "2026-10-05", "300.00", "2.5", "7.50", false]]);
    expect(st.base.toFixed(2)).toBe("800.00");
  });

  it("actual cash refund of collected goods reduces the base exactly once", async () => {
    const s = await invoice("2026-10-02", "10");
    await pay("2026-10-03", "1000");
    const r = await ret(s, "2026-10-06", "2", true);
    expect(r.refundAmount.toFixed(2)).toBe("200.00");
    const st = await postStatement(repA.id, "2026-10");
    expect(lines(st)).toEqual([[s.invoiceNo, "2026-10-03", "1000.00", "2.5", "25.00", false], [s.invoiceNo, "2026-10-06", "-200.00", "2.5", "-5.00", false]]);
    expect([st.base.toFixed(2), st.amount.toFixed(2)]).toEqual(["800.00", "20.00"]);
  });

  it("refund followed by reversal of another collection: the refund stays deducted; db:verify recomputes it", async () => {
    const s = await invoice("2026-10-01", "10");
    await pay("2026-10-01", "500");
    const p2 = await pay("2026-10-02", "500");
    await ret(s, "2026-10-03", "2", true); // fully paid: ৳200 refunded in cash
    await reverseCollection(admin, p2.id, { date: "2026-10-04", reason: "Cheque bounced" }, meta); // allowed: ৳500 still covers the refund
    await pay("2026-10-05", "300");
    const st = await postStatement(repA.id, "2026-10");
    expect(lines(st)).toEqual([
      [s.invoiceNo, "2026-10-01", "500.00", "2.5", "12.50", false],
      [s.invoiceNo, "2026-10-02", "500.00", "2.5", "12.50", false],
      [s.invoiceNo, "2026-10-03", "-200.00", "2.5", "-5.00", false],
      [s.invoiceNo, "2026-10-04", "-500.00", "2.5", "-12.50", false], // net money 1,000 − 200 − 500 = 300
      [s.invoiceNo, "2026-10-05", "300.00", "2.5", "7.50", false],
    ]);
    expect([st.base.toFixed(2), st.amount.toFixed(2)]).toEqual(["600.00", "15.00"]); // ৳800 collected − ৳200 refunded
    expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
  });

  it("return exceeding the outstanding balance creates account credit: not in F, deducted once through N − C, never twice after a reversal", async () => {
    const s = await invoice("2026-10-01", "10");
    await pay("2026-10-01", "500");
    const p2 = await pay("2026-10-02", "400"); // ৳100 still owed
    const r = await ret(s, "2026-10-03", "2", false); // ৳100 reduces what is owed, ৳100 becomes account credit
    expect([r.total.toFixed(2), r.refundAmount.toFixed(2)]).toEqual(["200.00", "0.00"]);
    await reverseCollection(admin, p2.id, { date: "2026-10-04", reason: "Cheque bounced" }, meta);
    await pay("2026-10-05", "300"); // what the invoice owes now: 1,000 − 500 − 200
    const st = await postStatement(repA.id, "2026-10");
    expect(lines(st)).toEqual([
      [s.invoiceNo, "2026-10-01", "500.00", "2.5", "12.50", false],
      [s.invoiceNo, "2026-10-02", "400.00", "2.5", "10.00", false],
      [s.invoiceNo, "2026-10-03", "-100.00", "2.5", "-2.50", false],
      [s.invoiceNo, "2026-10-04", "-300.00", "2.5", "-7.50", false],
      [s.invoiceNo, "2026-10-05", "300.00", "2.5", "7.50", false],
    ]);
    expect(st.base.toFixed(2)).toBe("800.00"); // ৳800 paid in cash for the ৳800 of goods kept
  });

  it("multiple and partial returns across months, with and without refund; posted months never change", async () => {
    const s = await invoice("2026-09-10", "10");
    await pay("2026-09-11", "600");
    await ret(s, "2026-09-20", "2", false); // ৳400 owed → AR only
    const sep = await postStatement(repA.id, "2026-09");
    expect(lines(sep)).toEqual([[s.invoiceNo, "2026-09-11", "600.00", "2.5", "15.00", false]]);
    const sepBefore = await prisma.commissionStatement.findUniqueOrThrow({ where: { id: sep.id }, include: { lines: true, events: true } });

    await pay("2026-10-02", "200"); // clears the invoice (1,000 − 600 − 200)
    const r2 = await ret(s, "2026-10-15", "3", true); // nothing owed: ৳300 refunded
    expect(r2.refundAmount.toFixed(2)).toBe("300.00");
    const oct = await postStatement(repA.id, "2026-10");
    expect(lines(oct)).toEqual([[s.invoiceNo, "2026-10-02", "200.00", "2.5", "5.00", false], [s.invoiceNo, "2026-10-15", "-300.00", "2.5", "-7.50", false]]);

    const r3 = await ret(s, "2026-11-05", "1", true);
    expect(r3.refundAmount.toFixed(2)).toBe("100.00");
    const nov = await postStatement(repA.id, "2026-11");
    expect(lines(nov)).toEqual([[s.invoiceNo, "2026-11-05", "-100.00", "2.5", "-2.50", false]]);
    // ৳800 collected − ৳400 refunded = ৳400 kept for ৳400 of goods kept: ৳10.00 in total.
    expect(await owed(repA.id)).toBe("10.00");
    expect(await prisma.commissionStatement.findUniqueOrThrow({ where: { id: sep.id }, include: { lines: true, events: true } })).toEqual(sepBefore);
    expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
  });
});
