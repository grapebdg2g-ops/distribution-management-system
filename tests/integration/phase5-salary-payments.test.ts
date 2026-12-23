/**
 * Phase 5 Step 6d (docs/PHASE5_STEP6D_PLAN.md §8): salary payments, Pay sheet (OD-9), unpaid salary (OD-10) and
 * payment reversal (S9, S10, P5, Q1, Q3, OD-7), through the services, the API and direct SQL; the record-level
 * decision check and its parity with dms_may_decide; privacy; concurrency; db:verify. The DB clock is real (Dec 2026
 * open); closed months come from Jul–Nov 2026 and test-only financial years 2024-25 and 2025-26.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { createStructure } from "@/server/modules/salary/structures";
import { generateSheet, getSheet, listSheets, employeeSalaryLines, salaryApprovals, submitSheet } from "@/server/modules/salary/sheets";
import { reverseSheet } from "@/server/modules/salary/reversals";
import { getPayment, paySheet, paySheetPreview, recordPayment, unpaidLines } from "@/server/modules/salary/payments";
import { reversePayment } from "@/server/modules/salary/payment-reversals";
import { canDecide, mayDecideSalaryPaymentReversal } from "@/server/modules/approvals/service";
import { decide } from "@/server/modules/approvals/decide";
import { createMoneyAccount, setMoneyAccountActive } from "@/server/modules/accounting/money-accounts";
import { updateSettings } from "@/server/modules/settings/service";
import { lockPeriod, requestClose } from "@/server/modules/accounting/period";
import { postJournal } from "@/server/posting/journal";
import { runChecks } from "../../scripts/verify-ledgers";
import { dbDateToISO as dbDate, todayISO } from "@/lib/dates";
import { TODAY, freshDb, fundAccount, meta, superAdmin, userWithCustomRole, userWithRole } from "../helpers";
import { call } from "../http";
import { GET as approvalsGet } from "@/app/api/v1/approvals/route";
import { POST as decisionPost } from "@/app/api/v1/approvals/[id]/decision/route";
import { GET as paymentsGet, POST as paymentsPost } from "@/app/api/v1/salary-payments/route";
import { GET as paymentGet } from "@/app/api/v1/salary-payments/[id]/route";
import { POST as paymentReversePost } from "@/app/api/v1/salary-payments/[id]/reverse/route";
import { GET as payPreviewGet, POST as payPost } from "@/app/api/v1/salary-sheets/[id]/pay/route";
import { GET as unpaidGet } from "@/app/api/v1/salary/unpaid/route";
import { GET as salaryApprovalsGet } from "@/app/api/v1/salary/approvals/route";

type Who = Awaited<ReturnType<typeof userWithRole>>;

let admin: Who; // Super Admin
let maker: Who; // salary VIEW + CREATE (generates and submits sheets)
let accountant: Who; // salary ALL + approvals + accounting:APPROVE — posts sheets, records most payments
let adminB: Who; // salary ALL + approvals
let adminC: Who; // salary ALL + approvals — the usual independent approver
let payee: Who; // ADMIN role, linked to employee EP (whose line is on every sheet)
let payer: Who; // custom: salary VIEW + POST only (no accounting:APPROVE, no salary:APPROVE)
let manager: Who;
let salesManager: Who;
let dataEntry: Who;
let noSalary: Who;
let srLogin: Who;
let cash: { id: string; coaId: string };
let petty: { id: string; coaId: string };
const E: Record<string, string> = {};
const url = process.env.DATABASE_URL!;

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const err = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as { code: string; message: string; details?: Record<string, unknown> }; } throw new Error("expected a refusal"); };
const setThreshold = (v: string) => prisma.systemSetting.upsert({ where: { key: "posting.journalApprovalThreshold" }, update: { value: v }, create: { key: "posting.journalApprovalThreshold", value: v, group: "BUSINESS" } });
const policy = (value: string) => updateSettings(admin.auth, { "payments.overdrawPolicy": value }, meta);
const tomorrow = () => { const t = new Date(`${todayISO()}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); };

async function employee(code: string, joinDate = "2024-01-01") {
  return (await prisma.employee.create({ data: { code, name: `Test Employee ${code}`, joinDate: d(joinDate), status: "ACTIVE" }, select: { id: true } })).id;
}
/** A posted sheet for the month (maker generates and submits, the accountant approves = posts). */
async function posted(month: string) {
  const g = await generateSheet(maker.auth, { month }, meta);
  const s = await submitSheet(maker.auth, g.id, meta);
  await decide(accountant.auth, s.approvalId, "APPROVED", null, meta);
  return g.id;
}
const lineOf = async (sheetId: string, emp: string) => prisma.salarySheetLine.findUniqueOrThrow({ where: { sheetId_employeeId: { sheetId, employeeId: emp } } });
const pay = (who: Who, lineId: string, amount: string, date = TODAY, more: Record<string, unknown> = {}) =>
  recordPayment(who.auth, { sheetLineId: lineId, moneyAccountId: cash.id, amount, date, ...more }, meta);
const unpaidOf = async (lineId: string) => {
  const l = await prisma.salarySheetLine.findUniqueOrThrow({ where: { id: lineId }, select: { sheetId: true } });
  return (await getSheet(l.sheetId)).lines.find((x) => x.id === lineId)!.unpaid;
};

/** Direct SQL: a payment row and its journal written past the service (the database guards still run). */
async function rawPayment(lineId: string, amount: string, createdById: string, date = TODAY) {
  return withTx(async (tx) => {
    const line = await tx.salarySheetLine.findUniqueOrThrow({ where: { id: lineId } });
    const id = `sp-6d-raw-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const je = await postJournal(tx, {
      date, source: "SALARY_PAYMENT", sourceId: id, narration: "raw", userId: createdById,
      lines: [{ account: { key: "PAYROLL_PAYABLE" }, debit: amount, employeeId: line.employeeId }, { account: { id: cash.coaId }, credit: amount, employeeId: line.employeeId }],
    });
    return tx.salaryPayment.create({ data: { id, paymentNo: `SLP-RAW-${id.slice(-6)}`, date: d(date), sheetLineId: lineId, employeeId: line.employeeId, moneyAccountId: cash.id, amount, createdById, journalEntryId: je.id } });
  });
}
/** Direct SQL: a payment reversal (mirror journal) written past the service. */
async function rawReversal(paymentId: string, createdById: string, approvalId: string | null = null) {
  return withTx(async (tx) => {
    const p = await tx.salaryPayment.findUniqueOrThrow({ where: { id: paymentId }, include: { journalEntry: { include: { lines: true } } } });
    const { reverseJournal } = await import("@/server/posting/journal");
    const rev = await reverseJournal(tx, p.journalEntryId, { date: dbDate(p.date), reason: "raw", userId: createdById, approvalRequestId: approvalId });
    return tx.salaryPaymentReversal.create({ data: { reversalNo: `SPR-RAW-${Date.now()}`, paymentId, reason: "raw", date: p.date, approvalId, createdById, journalEntryId: rev.id } });
  });
}

beforeAll(async () => {
  await freshDb();
  admin = await superAdmin();
  maker = await userWithCustomRole("P6D_MAKER", [["salary", "VIEW"], ["salary", "CREATE"]]);
  accountant = await userWithRole("ACCOUNTANT");
  adminB = await userWithRole("ADMIN");
  adminC = await userWithRole("ADMIN");
  payee = await userWithRole("ADMIN");
  payer = await userWithCustomRole("P6D_PAYER", [["salary", "VIEW"], ["salary", "POST"]]);
  manager = await userWithRole("MANAGER");
  salesManager = await userWithRole("SALES_MANAGER");
  dataEntry = await userWithRole("DATA_ENTRY_OPERATOR");
  noSalary = await userWithCustomRole("P6D_NO_SALARY", [["staff", "VIEW"], ["approvals", "VIEW"]]);
  srLogin = await userWithRole("SALES_REPRESENTATIVE");
  // Test-only earlier years (test database only): 2024-25 (closed in the dates test) and 2025-26 (locked in part).
  await prisma.financialYear.create({ data: { name: "FY 2024-25 (6d test)", startDate: d("2024-07-01"), endDate: d("2025-06-30") } });
  await prisma.financialYear.create({ data: { name: "FY 2025-26 (6d test)", startDate: d("2025-07-01"), endDate: d("2026-06-30") } });
  const c = await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } });
  cash = { id: c.id, coaId: c.coaId };
  await fundAccount(cash.id, "5000000", "2024-07-01");
  const p = await createMoneyAccount(admin.auth, { name: "Petty Cash 6d", kind: "CASH" }, meta);
  const pa = await prisma.moneyAccount.findUniqueOrThrow({ where: { id: (p as { id: string }).id } });
  petty = { id: pa.id, coaId: pa.coaId };
  E.a = await employee("S6D-A");
  E.b = await employee("S6D-B");
  E.p = await employee("S6D-P"); // the payee user's own salary
  await prisma.user.update({ where: { id: payee.user.id }, data: { employeeId: E.p } });
  await createStructure(maker.auth, { employeeId: E.a, effectiveFrom: "2024-07-01", gross: "30000" }, meta);
  await createStructure(maker.auth, { employeeId: E.b, effectiveFrom: "2024-07-01", gross: "20000" }, meta);
  await createStructure(maker.auth, { employeeId: E.p, effectiveFrom: "2024-07-01", gross: "10000" }, meta);
  // Net 0 in September 2026 only (left at the month's end): a line with nothing to pay (OD-4 posts nothing for it).
  E.z = (await prisma.employee.create({ data: { code: "S6D-Z", name: "Test Employee S6D-Z", joinDate: d("2024-01-01"), exitDate: d("2026-09-30"), status: "INACTIVE" }, select: { id: true } })).id;
  await createStructure(maker.auth, { employeeId: E.z, effectiveFrom: "2026-09-01", gross: "5000", components: [{ name: "Advance recovery", type: "DEDUCTION", amount: "5000" }] }, meta);
  await setThreshold("100000");
  await policy("BLOCK");
});

// ---------------------------------------------------------------------------------------------------------------
describe("payments on one line (S5-pay, S6)", () => {
  let sheetId = "";
  let lineA = "";

  it("partial then full payment through the API; the journal is Dr 2410 / Cr cash naming the employee; unpaid is derived", async () => {
    sheetId = await posted("2026-07");
    lineA = (await lineOf(sheetId, E.a)).id;
    const r1 = await call(paymentsPost, "/api/v1/salary-payments", accountant, { method: "POST", body: { sheetLineId: lineA, moneyAccountId: cash.id, amount: "10000", date: "2026-07-31", reference: "CHQ-1" }, idempotencyKey: "idem-6d-pay-1" });
    expect(r1.status, JSON.stringify(r1.json)).toBe(200);
    const p1 = r1.json.data as { id: string; paymentNo: string; unpaidAfter: string };
    expect(p1.paymentNo).toMatch(/^SLP-/);
    expect(p1.unpaidAfter).toBe("20000.00");
    const je = await prisma.journalEntry.findFirstOrThrow({ where: { source: "SALARY_PAYMENT", sourceId: p1.id }, include: { lines: { include: { account: true } } } });
    expect(dbDate(je.date)).toBe("2026-07-31");
    expect(je.narration).not.toMatch(/Test Employee/);
    const dr = je.lines.find((l) => Number(l.debit) > 0)!;
    const cr = je.lines.find((l) => Number(l.credit) > 0)!;
    expect(dr.account.systemKey).toBe("PAYROLL_PAYABLE");
    expect(cr.accountId).toBe(cash.coaId);
    expect([dr.employeeId, cr.employeeId]).toEqual([E.a, E.a]);
    // A replay returns the same response and records nothing more.
    const again = await call(paymentsPost, "/api/v1/salary-payments", accountant, { method: "POST", body: { sheetLineId: lineA, moneyAccountId: cash.id, amount: "10000", date: "2026-07-31", reference: "CHQ-1" }, idempotencyKey: "idem-6d-pay-1" });
    expect(again.json).toMatchObject({ replayed: true });
    expect(await prisma.salaryPayment.count({ where: { sheetLineId: lineA } })).toBe(1);

    await pay(accountant, lineA, "20000");
    expect(await unpaidOf(lineA)).toBe("0.00");
    const s = await getSheet(sheetId);
    expect(s.lines.find((l) => l.id === lineA)).toMatchObject({ paid: "30000.00", unpaid: "0.00", reversed: "0.00", payments: 2 });
    expect(s.totalPaid).toBe("30000.00");
    expect(s.totalUnpaid).toBe("30000.00");
    expect(s.payments.length).toBe(2);
    const listed = (await listSheets({ page: 1, pageSize: 25, dir: "desc" })).rows.find((r) => r.id === sheetId)!;
    expect(listed).toMatchObject({ paid: "30000.00", unpaid: "30000.00" });
    expect((await employeeSalaryLines(E.a)).find((l) => l.id === lineA)).toMatchObject({ paid: "30000.00", unpaid: "0.00" });
  });

  it("a further ৳0.01 is refused by the service (field error) and by the database (DMS_SALARY_OVERPAID)", async () => {
    const e = await err(pay(accountant, lineA, "0.01"));
    expect(e.code).toBe("VALIDATION_ERROR");
    expect(e.message).toMatch(/Nothing is left unpaid/);
    const lineB = (await lineOf(sheetId, E.b)).id;
    const over = await err(pay(accountant, lineB, "20000.01"));
    expect(over.message).toMatch(/More than the unpaid salary of ৳ ?20,000\.00/);
    expect((await err(rawPayment(lineA, "0.01", accountant.user.id))).message).toMatch(/DMS_SALARY_OVERPAID/);
    expect(await prisma.salaryPayment.count({ where: { sheetLineId: lineA } })).toBe(2);
    // Amounts with three decimals and zero are refused before anything is read.
    expect((await err(pay(accountant, lineB, "1.005"))).code).toBe("VALIDATION_ERROR");
    expect((await err(pay(accountant, lineB, "0"))).code).toBe("VALIDATION_ERROR");
  });

  it("S6: two parallel payments for the last taka — exactly one succeeds", async () => {
    const lineB = (await lineOf(sheetId, E.b)).id;
    await pay(accountant, lineB, "19999");
    const rs = await Promise.allSettled([pay(accountant, lineB, "1"), pay(adminB, lineB, "1")]);
    expect(rs.filter((r) => r.status === "fulfilled").length).toBe(1);
    expect(await unpaidOf(lineB)).toBe("0.00");
  });

  it("an unposted sheet's line cannot be paid; an inactive account is refused", async () => {
    const g = await generateSheet(maker.auth, { month: "2026-08" }, meta);
    const draftLine = (await lineOf(g.id, E.a)).id;
    expect((await err(pay(accountant, draftLine, "1", TODAY))).code).toBe("BUSINESS_RULE");
    expect((await err(rawPayment(draftLine, "1", accountant.user.id))).message).toMatch(/DMS_SALARY_INVALID/);
    const s = await submitSheet(maker.auth, g.id, meta);
    await decide(accountant.auth, s.approvalId, "APPROVED", null, meta);
    const till = (await createMoneyAccount(admin.auth, { name: "Closed Till 6d", kind: "CASH" }, meta)) as { id: string };
    await setMoneyAccountActive(admin.auth, till.id, false, meta);
    expect((await prisma.moneyAccount.findUniqueOrThrow({ where: { id: till.id } })).isActive).toBe(false);
    expect((await err(recordPayment(accountant.auth, { sheetLineId: draftLine, moneyAccountId: till.id, amount: "1", date: TODAY }, meta))).code).toBe("VALIDATION_ERROR");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("payment dates", () => {
  it("before the month's last day and in the future are refused; the month's last day is allowed", async () => {
    const s = await prisma.salarySheet.findFirstOrThrow({ where: { month: d("2026-08-01") } });
    const lineA = (await lineOf(s.id, E.a)).id;
    const before = await err(pay(accountant, lineA, "100", "2026-08-30"));
    expect(before.code).toBe("VALIDATION_ERROR");
    expect(before.message).toMatch(/from 31-08-2026/);
    expect((await err(pay(accountant, lineA, "100", tomorrow()))).message).toMatch(/future/);
    expect((await err(rawPayment(lineA, "100", accountant.user.id, "2026-08-30"))).message).toMatch(/DMS_SALARY_INVALID/);
    expect(await prisma.salaryPayment.count({ where: { sheetLineId: lineA } })).toBe(0);
    await pay(accountant, lineA, "100", "2026-08-31");
    expect(await unpaidOf(lineA)).toBe("29900.00");
  });

  it("a locked period and a closed year refuse the payment; nothing is recorded", async () => {
    // 2025-05 (FY 2024-25) and 2025-07 (FY 2025-26) posted while their periods are open.
    const may = await posted("2025-05");
    const jul = await posted("2025-07");
    const fy25 = await prisma.financialYear.findFirstOrThrow({ where: { name: "FY 2025-26 (6d test)" } });
    await lockPeriod(accountant.auth, fy25.id, { lockedThrough: "2025-09-30" }, meta);
    const journals = await prisma.journalEntry.count();
    const julA = (await lineOf(jul, E.a)).id;
    const locked = await err(pay(accountant, julA, "100", "2025-08-15"));
    expect(locked.code).toMatch(/PERIOD_CLOSED|BUSINESS_RULE/);
    expect(locked.message).toMatch(/locked through 30-09-2025/);
    expect(await prisma.journalEntry.count()).toBe(journals);
    expect(await prisma.salaryPayment.count({ where: { sheetLineId: julA } })).toBe(0);
    await pay(accountant, julA, "100", "2025-10-01"); // after the lock: allowed

    const fy24 = await prisma.financialYear.findFirstOrThrow({ where: { name: "FY 2024-25 (6d test)" } });
    await lockPeriod(accountant.auth, fy24.id, { lockedThrough: "2025-06-30" }, meta);
    const c = await requestClose(adminB.auth, fy24.id, { reason: "Year end (6d test)" }, meta);
    await decide(admin.auth, c.approvalId, "APPROVED", "Closed", meta);
    const mayA = (await lineOf(may, E.a)).id;
    const closed = await err(pay(accountant, mayA, "100", "2025-06-15"));
    expect(closed.code).toMatch(/PERIOD_CLOSED|BUSINESS_RULE/);
    expect(closed.message).toMatch(/closed|locked/);
    expect(await prisma.salaryPayment.count({ where: { sheetLineId: mayA } })).toBe(0);
    await pay(accountant, mayA, "100", "2025-10-02"); // the open year after it: allowed
    const refusals = await prisma.auditLog.count({ where: { action: "PAY_REFUSED", entityId: { in: [julA, mayA] } } });
    expect(refusals).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("S10b: never to the recorder's own salary", () => {
  it("the payee's own login cannot pay its own line (service and SQL)", async () => {
    const s = await prisma.salarySheet.findFirstOrThrow({ where: { month: d("2026-07-01") } });
    const own = (await lineOf(s.id, E.p)).id;
    const e = await err(pay(payee, own, "100"));
    expect(e.code).toBe("FORBIDDEN");
    expect(e.message).toMatch(/your own salary/);
    expect((await err(rawPayment(own, "100", payee.user.id))).message).toMatch(/DMS_SALARY_OWN_PAYMENT/);
    expect(await prisma.salaryPayment.count({ where: { sheetLineId: own } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "PAY_REFUSED", entityId: own, userId: payee.user.id } })).toBe(1);
    const viaApi = await call(paymentsPost, "/api/v1/salary-payments", payee, { method: "POST", body: { sheetLineId: own, moneyAccountId: cash.id, amount: "100", date: TODAY }, idempotencyKey: "idem-6d-own" });
    expect(viaApi.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("overdraw policy (Phase 4, unchanged)", () => {
  it("BLOCK, APPROVER_OVERRIDE without / with a reason and permission, ALLOW", async () => {
    await fundAccount(petty.id, "1000", "2026-07-01");
    const s = await prisma.salarySheet.findFirstOrThrow({ where: { month: d("2026-08-01") } });
    const lineB = (await lineOf(s.id, E.b)).id;
    const viaPetty = (who: Who, amount: string, overdrawReason?: string) => recordPayment(who.auth, { sheetLineId: lineB, moneyAccountId: petty.id, amount, date: TODAY, ...(overdrawReason ? { overdrawReason } : {}) }, meta);
    await policy("BLOCK");
    expect((await err(viaPetty(accountant, "1500"))).code).toBe("BUSINESS_RULE");
    expect((await err(viaPetty(accountant, "1500", "Urgent"))).code).toBe("FORBIDDEN");
    await policy("APPROVER_OVERRIDE");
    expect((await err(viaPetty(accountant, "1500"))).code).toBe("BUSINESS_RULE");
    expect((await err(viaPetty(payer, "1500", "Urgent"))).code).toBe("FORBIDDEN"); // no accounting:APPROVE
    expect(await prisma.salaryPayment.count({ where: { sheetLineId: lineB } })).toBe(0);
    const ok = await viaPetty(accountant, "1500", "Urgent salary, bank closed");
    const o = await prisma.auditLog.findFirstOrThrow({ where: { action: "OVERDRAW_OVERRIDE", entity: "SalaryPayment", entityId: ok.id } });
    expect((o.after as { document: string }).document).toBe(`Salary payment ${ok.paymentNo}`);
    expect(JSON.stringify(o.after)).not.toMatch(/Test Employee/);
    await policy("ALLOW");
    await viaPetty(payer, "100");
    await policy("BLOCK");
    expect(await unpaidOf(lineB)).toBe("18400.00");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("Pay sheet (OD-9)", () => {
  it("pays every line's full unpaid amount, skips the own line and fully paid lines with a notice; audited", async () => {
    const sheetId = await posted("2026-09");
    const lineA = (await lineOf(sheetId, E.a)).id;
    const lineB = (await lineOf(sheetId, E.b)).id;
    const lineP = (await lineOf(sheetId, E.p)).id;
    const lineZ = (await lineOf(sheetId, E.z)).id;
    expect((await lineOf(sheetId, E.z)).net.toString()).toBe("0");
    await pay(accountant, lineA, "5000");
    await pay(accountant, lineB, "20000"); // fully paid
    const preview = await paySheetPreview(sheetId, payee.auth);
    expect(preview.pay.map((x) => [x.lineId, x.amount.toFixed(2)])).toEqual([[lineA, "25000.00"]]);
    expect(preview.skipped.map((x) => [x.lineId, x.reason]).sort()).toEqual([[lineB, "NOTHING_UNPAID"], [lineP, "OWN_LINE"], [lineZ, "NOTHING_UNPAID"]].sort());
    const pv = await call(payPreviewGet, `/api/v1/salary-sheets/${sheetId}/pay`, payee, { params: { id: sheetId } });
    expect(pv.status).toBe(200);
    expect(pv.json.data).toMatchObject({ total: "25000.00" });

    const r = await call(payPost, `/api/v1/salary-sheets/${sheetId}/pay`, payee, { method: "POST", body: { moneyAccountId: cash.id, date: TODAY, reference: "BATCH-9" }, params: { id: sheetId }, idempotencyKey: "idem-6d-paysheet" });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const res = r.json.data as { total: string; payments: { lineId: string; amount: string }[]; skipped: { lineId: string; reason: string }[] };
    expect(res.total).toBe("25000.00");
    expect(res.payments.map((p) => [p.lineId, p.amount])).toEqual([[lineA, "25000.00"]]);
    expect(res.skipped.find((x) => x.lineId === lineP)!.reason).toBe("OWN_LINE");
    expect(res.skipped.find((x) => x.lineId === lineZ)!.reason).toBe("NOTHING_UNPAID");
    expect(await prisma.salaryPayment.count({ where: { sheetLineId: lineZ } })).toBe(0);
    expect(await unpaidOf(lineA)).toBe("0.00");
    expect(await unpaidOf(lineP)).toBe("10000.00");
    expect(await prisma.auditLog.count({ where: { action: "PAY_SHEET", entityId: sheetId } })).toBe(1);
    const payAudit = await prisma.auditLog.findFirstOrThrow({ where: { action: "PAY", userId: payee.user.id } });
    expect(payAudit.after).toMatchObject({ via: "sheet", authorization: { actorId: payee.user.id } });
    // Nothing left for this user: refused.
    expect((await err(paySheet(payee.auth, sheetId, { moneyAccountId: cash.id, date: TODAY }, meta))).message).toMatch(/Nothing on this sheet/);
    // Another user pays the remaining (payee's) line.
    const rest = await paySheet(accountant.auth, sheetId, { moneyAccountId: cash.id, date: TODAY }, meta);
    expect(rest.payments.map((p) => p.lineId)).toEqual([lineP]);
    expect((await getSheet(sheetId)).totalUnpaid).toBe("0.00");
  });

  it("all or nothing: the overdraw check on the total refuses the whole batch", async () => {
    const sheetId = await posted("2026-10");
    const payments = await prisma.salaryPayment.count();
    const journals = await prisma.journalEntry.count();
    const e = await err(paySheet(accountant.auth, sheetId, { moneyAccountId: petty.id, date: TODAY }, meta));
    expect(e.code).toBe("BUSINESS_RULE");
    expect(await prisma.salaryPayment.count()).toBe(payments);
    expect(await prisma.journalEntry.count()).toBe(journals);
    expect(await prisma.auditLog.count({ where: { action: "PAY_SHEET_REFUSED", entityId: sheetId } })).toBe(1);
    // Before the month's end and without salary:POST: refused too.
    expect((await err(paySheet(accountant.auth, sheetId, { moneyAccountId: cash.id, date: "2026-10-30" }, meta))).code).toBe("VALIDATION_ERROR");
    expect((await err(paySheet(maker.auth, sheetId, { moneyAccountId: cash.id, date: TODAY }, meta))).code).toBe("FORBIDDEN");
  });

  it("the Unpaid list shows lines of posted sheets with unpaid > 0 (OD-10)", async () => {
    const u = await unpaidLines();
    expect(u.rows.every((r) => Number(r.unpaid) > 0)).toBe(true);
    const oct = await prisma.salarySheet.findFirstOrThrow({ where: { month: d("2026-10-01") } });
    expect(u.rows.filter((r) => r.sheetId === oct.id).map((r) => r.unpaid).sort()).toEqual(["10000.00", "20000.00", "30000.00"]);
    const api = await call(unpaidGet, "/api/v1/salary/unpaid?month=2026-10", accountant);
    expect(api.status).toBe(200);
    expect((api.json.data as { total: string }).total).toBe("60000.00");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("payment reversal (S9, S10, P5, Q1, Q3, OD-7)", () => {
  let oct = "";
  let pA = { id: "", paymentNo: "" }; // A's Oct payment by the accountant
  let pP = { id: "", paymentNo: "" }; // the payee's Oct payment by the accountant

  it("direct ≤ threshold by a non-recorder: mirror journal (D8 date), unpaid rises, the sheet stays POSTED", async () => {
    oct = (await prisma.salarySheet.findFirstOrThrow({ where: { month: d("2026-10-01") } })).id;
    const lineA = (await lineOf(oct, E.a)).id;
    pA = await pay(accountant, lineA, "10000");
    pP = await pay(accountant, (await lineOf(oct, E.p)).id, "10000");
    const x = await pay(accountant, lineA, "500");
    const r = await call(paymentReversePost, `/api/v1/salary-payments/${x.id}/reverse`, adminC, { method: "POST", body: { reason: "Paid twice by mistake" }, params: { id: x.id }, idempotencyKey: "idem-6d-rev-1" });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const res = r.json.data as { status: string; reversalNo: string; date: string };
    expect(res.status).toBe("REVERSED");
    expect(res.reversalNo).toMatch(/^SPR-/);
    expect(res.date).toBe(TODAY);
    const orig = await prisma.salaryPayment.findUniqueOrThrow({ where: { id: x.id }, include: { journalEntry: { include: { lines: true } }, reversal: { include: { journalEntry: { include: { lines: true } } } } } });
    const rev = orig.reversal!.journalEntry;
    expect(rev.reversalOfId).toBe(orig.journalEntryId);
    expect(rev.lines.map((l) => [l.accountId, l.debit.toString(), l.credit.toString(), l.employeeId]).sort())
      .toEqual(orig.journalEntry.lines.map((l) => [l.accountId, l.credit.toString(), l.debit.toString(), l.employeeId]).sort());
    expect(await unpaidOf(lineA)).toBe("20000.00");
    expect((await getSheet(oct)).lines.find((l) => l.id === lineA)).toMatchObject({ reversed: "500.00", paid: "10000.00" });
    expect((await prisma.salarySheet.findUniqueOrThrow({ where: { id: oct } })).status).toBe("POSTED");
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: "REVERSE", entity: "SalaryPayment", entityId: x.id } });
    expect(a.after).toMatchObject({ path: "direct", recorderId: accountant.user.id, authorization: { actorId: adminC.user.id, permissions: { "salary:APPROVE": true } } });
    // Already reversed: refused.
    expect((await err(reversePayment(adminB.auth, x.id, { reason: "Again" }, meta))).message).toMatch(/already reversed/);
  });

  it("P5: the recorder cannot reverse directly (service and SQL); Q3: neither can the payee's login", async () => {
    const rec = await err(reversePayment(accountant.auth, pA.id, { reason: "Mine" }, meta));
    expect(rec.code).toBe("FORBIDDEN");
    expect(rec.message).toMatch(/P5/);
    expect((await err(rawReversal(pA.id, accountant.user.id))).message).toMatch(/DMS_SALARY_RECORDER/);
    const own = await err(reversePayment(payee.auth, pP.id, { reason: "Mine" }, meta));
    expect(own.code).toBe("FORBIDDEN");
    expect(own.message).toMatch(/Q3/);
    expect((await err(rawReversal(pP.id, payee.user.id))).message).toMatch(/DMS_SALARY_OWN_PAYMENT/);
    // Without salary:APPROVE: refused; the reason is required.
    expect((await err(reversePayment(payer.auth, pA.id, { reason: "x" }, meta))).code).toBe("FORBIDDEN");
    expect((await err(reversePayment(adminC.auth, pA.id, { reason: "" }, meta))).code).toBe("VALIDATION_ERROR");
    expect(await prisma.salaryPaymentReversal.count({ where: { paymentId: { in: [pA.id, pP.id] } } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "REVERSE_REFUSED", entityId: pA.id } })).toBeGreaterThanOrEqual(2);
  });

  it("threshold: equal is direct, ৳0.01 more needs a request", async () => {
    await setThreshold("10000");
    const lineB = (await lineOf(oct, E.b)).id;
    const eq = await pay(accountant, lineB, "10000");
    const more = await pay(accountant, lineB, "5000");
    expect((await reversePayment(adminC.auth, eq.id, { reason: "Equal" }, meta)).status).toBe("REVERSED");
    await setThreshold("4999.99");
    const r = await reversePayment(adminC.auth, more.id, { reason: "Above" }, meta);
    expect(r.status).toBe("PENDING_APPROVAL");
    expect((await err(reversePayment(adminB.auth, more.id, { reason: "Again" }, meta))).message).toMatch(/already waiting/);
    // The database refuses a direct reversal above the threshold.
    expect((await err(rawReversal(more.id, adminB.user.id))).message).toMatch(/DMS_APPROVAL_REQUIRED/);
    await decide(adminB.auth, (r as { approvalId: string }).approvalId, "REJECTED", "Keep it", meta);
    expect(await prisma.auditLog.count({ where: { action: "REVERSE_REJECTED", entityId: more.id } })).toBe(1);
    expect((await getPayment(more.id)).status).toBe("PAID");
  });

  it("Q1: the recorder may request; the recorder may not approve; an independent approver reverses", async () => {
    await setThreshold("1000");
    const req = await reversePayment(accountant.auth, pA.id, { reason: "Wrong account" }, meta);
    expect(req.status).toBe("PENDING_APPROVAL");
    const approvalId = (req as { approvalId: string }).approvalId;
    const ar = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
    expect(ar).toMatchObject({ type: "SALARY_PAYMENT_REVERSAL", entity: "SalaryPayment", entityId: pA.id });
    expect(ar.reason).not.toMatch(/Test Employee|10,000|10000/);
    // Notifications: only users who may decide — not the requester / recorder, not the payee's login.
    const told = (await prisma.notification.findMany({ where: { type: "APPROVAL_PENDING", body: ar.reason }, select: { userId: true, body: true, link: true } }));
    const ids = told.map((n) => n.userId);
    expect(ids).toEqual(expect.arrayContaining([admin.user.id, adminB.user.id, adminC.user.id]));
    expect(ids).not.toContain(accountant.user.id);
    expect(ids).toContain(payee.user.id); // not this payment's payee: may decide (the payee case is below)
    expect(ids).not.toContain(manager.user.id);
    expect(told.every((n) => n.link === "/salary/approvals")).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: "REVERSE_REQUESTED", entityId: pA.id } })).toBe(1);

    expect((await err(decide(accountant.auth, approvalId, "APPROVED", null, meta))).code).toBe("FORBIDDEN"); // own request
    const viaApi = await call(decisionPost, `/api/v1/approvals/${approvalId}/decision`, adminC, { method: "POST", body: { decision: "APPROVED" }, params: { id: approvalId }, idempotencyKey: "idem-6d-dec-1" });
    expect(viaApi.status, JSON.stringify(viaApi.json)).toBe(200);
    const rev = await prisma.salaryPaymentReversal.findUniqueOrThrow({ where: { paymentId: pA.id } });
    expect(rev).toMatchObject({ approvalId, createdById: adminC.user.id });
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: "REVERSE", entityId: pA.id } });
    expect(a.after).toMatchObject({ path: "request", approvalRequestId: approvalId });
    // The requester is told of the decision with a link to the payment.
    const n = await prisma.notification.findFirstOrThrow({ where: { userId: accountant.user.id, type: "APPROVAL_DECIDED" }, orderBy: { createdAt: "desc" } });
    expect(n.link).toBe(`/salary/payments/${pA.id}`);
  });

  it("Q1 / P5 record level: a request by another user is refused to the recorder; Q3 and OD-7 for the payee's login", async () => {
    const lineB = (await lineOf(oct, E.b)).id;
    const p = await pay(accountant, lineB, "2000");
    const r = await reversePayment(adminB.auth, p.id, { reason: "Duplicate" }, meta);
    const approvalId = (r as { approvalId: string }).approvalId;
    const rec = await err(decide(accountant.auth, approvalId, "APPROVED", null, meta));
    expect(rec.code).toBe("FORBIDDEN");
    expect(rec.message).toMatch(/You recorded this salary payment/);
    // Rejecting is deciding too: refused to the recorder.
    expect((await err(decide(accountant.auth, approvalId, "REJECTED", "No", meta))).code).toBe("FORBIDDEN");
    // Database: the decision written by hand for the recorder is refused (dms_may_decide).
    const raw = await err(withTx((tx) => tx.approvalRequest.update({ where: { id: approvalId }, data: { status: "APPROVED", decidedById: accountant.user.id, decidedAt: new Date() } })));
    expect(raw.message).toMatch(/DMS_/);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).status).toBe("PENDING");
    expect(await prisma.auditLog.count({ where: { action: "REVERSE_REFUSED", entityId: p.id, userId: accountant.user.id } })).toBe(2);
    await decide(adminC.auth, approvalId, "APPROVED", null, meta);
    expect(await prisma.salaryPaymentReversal.count({ where: { paymentId: p.id } })).toBe(1);

    // OD-7: the payee's login may ask for the reversal of its own payment; it may neither perform nor approve it.
    const own = await reversePayment(payee.auth, pP.id, { reason: "Wrong amount" }, meta);
    expect(own.status).toBe("PENDING_APPROVAL");
    const ownReq = (own as { approvalId: string }).approvalId;
    const told = (await prisma.notification.findMany({ where: { type: "APPROVAL_PENDING", body: (await prisma.approvalRequest.findUniqueOrThrow({ where: { id: ownReq } })).reason } })).map((n) => n.userId);
    expect(told).not.toContain(payee.user.id);
    expect(told).not.toContain(accountant.user.id);
    await decide(adminB.auth, ownReq, "REJECTED", "Not now", meta);
    const byB = await reversePayment(adminB.auth, pP.id, { reason: "Wrong amount" }, meta);
    const byBReq = (byB as { approvalId: string }).approvalId;
    const q3 = await err(decide(payee.auth, byBReq, "APPROVED", null, meta));
    expect(q3.code).toBe("FORBIDDEN");
    expect(q3.message).toMatch(/your own salary/);
    const rawQ3 = await err(withTx((tx) => tx.approvalRequest.update({ where: { id: byBReq }, data: { status: "APPROVED", decidedById: payee.user.id, decidedAt: new Date() } })));
    expect(rawQ3.message).toMatch(/DMS_/);
    // The salary approvals screen shows the blockers to them; the Approve button is hidden for them.
    const forPayee = (await salaryApprovals({ page: 1, pageSize: 50, dir: "desc", status: "PENDING" }, payee.auth)).rows.find((x) => x.id === byBReq)!;
    expect(forPayee.blockers.map((b) => b.code)).toEqual(["OWN_PAYMENT"]);
    expect(forPayee.paymentNo).toBe(pP.paymentNo);
    const forRecorder = (await salaryApprovals({ page: 1, pageSize: 50, dir: "desc", status: "PENDING" }, accountant.auth)).rows.find((x) => x.id === byBReq)!;
    expect(forRecorder.blockers.map((b) => b.code)).toEqual(["RECORDER"]);
    const forC = (await salaryApprovals({ page: 1, pageSize: 50, dir: "desc", status: "PENDING" }, adminC.auth)).rows.find((x) => x.id === byBReq)!;
    expect(forC.blockers).toEqual([]);
    const detail = await getPayment(pP.id, payee.auth);
    expect(detail).toMatchObject({ status: "REVERSAL_PENDING", viewer: { isPayee: true, isRecorder: false }, pendingReversalId: byBReq });
  });

  it("record-level parity: the app's check equals dms_may_decide for each kind of user", async () => {
    const req = await prisma.approvalRequest.findFirstOrThrow({ where: { type: "SALARY_PAYMENT_REVERSAL", status: "PENDING", entityId: pP.id } });
    const sql = async (who: Who) => (await prisma.$queryRaw<{ ok: boolean }[]>`SELECT dms_may_decide(${who.user.id}, 'SALARY_PAYMENT_REVERSAL', 'SalaryPayment', ${req.entityId}) AS ok`)[0].ok;
    const cases: [string, Who, boolean][] = [
      ["independent approver", adminC, true], ["Super Admin", admin, true], ["requester (not recorder)", adminB, true],
      ["recorder", accountant, false], ["payee's login", payee, false], ["no salary:APPROVE", manager, false], ["salary POST only", payer, false],
    ];
    for (const [label, who, expected] of cases) {
      const app = await mayDecideSalaryPaymentReversal(prisma, who.auth, req);
      expect([label, app]).toEqual([label, expected]);
      expect([label, await sql(who)]).toEqual([label, expected]);
    }
    // The requester ≠ decider rule is the general one (decideApprovalIn and the approval trigger), not record level.
    expect((await err(decide(adminB.auth, req.id, "APPROVED", null, meta))).message).toMatch(/your own request/);
    // A wrong entity is refused by both.
    expect((await prisma.$queryRaw<{ ok: boolean }[]>`SELECT dms_may_decide(${adminC.user.id}, 'SALARY_PAYMENT_REVERSAL', 'SalarySheet', ${oct}) AS ok`)[0].ok).toBe(false);
    expect(await mayDecideSalaryPaymentReversal(prisma, adminC.auth, { type: "SALARY_PAYMENT_REVERSAL", entity: "SalarySheet", entityId: oct })).toBe(false);
    // Sheet-reversal O1 is unchanged: the sheet's poster may decide another user's sheet reversal request.
    expect(canDecide(accountant.auth, "SALARY_SHEET_REVERSAL")).toBe(true);
    expect((await prisma.$queryRaw<{ ok: boolean }[]>`SELECT dms_may_decide(${accountant.user.id}, 'SALARY_SHEET_REVERSAL', 'SalarySheetReversal', ${oct}) AS ok`)[0].ok).toBe(true);
    // The independent approver decides it.
    await decide(adminC.auth, req.id, "APPROVED", null, meta);
    expect(await prisma.salaryPaymentReversal.count({ where: { paymentId: pP.id } })).toBe(1);
  });

  it("P3: a sheet with a payment — even one later reversed — is never reversed as a whole", async () => {
    await setThreshold("1000000");
    const e = await err(reverseSheet(adminC.auth, oct, { reason: "Redo" }, meta));
    expect(e.message).toMatch(/has had a payment/);
    expect((await prisma.salarySheet.findUniqueOrThrow({ where: { id: oct } })).status).toBe("POSTED");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("privacy of every payment endpoint", () => {
  it("users without the salary permissions get 403 everywhere", async () => {
    const p = await prisma.salaryPayment.findFirstOrThrow();
    const s = await prisma.salarySheet.findFirstOrThrow({ where: { status: "POSTED" } });
    const line = await prisma.salarySheetLine.findFirstOrThrow({ where: { sheetId: s.id } });
    for (const who of [manager, salesManager, dataEntry, noSalary, srLogin]) {
      const st = [
        await call(paymentsGet, "/api/v1/salary-payments", who),
        await call(paymentsPost, "/api/v1/salary-payments", who, { method: "POST", body: { sheetLineId: line.id, moneyAccountId: cash.id, amount: "1", date: TODAY }, idempotencyKey: `pp1-${who.user.id}` }),
        await call(paymentGet, `/api/v1/salary-payments/${p.id}`, who, { params: { id: p.id } }),
        await call(paymentReversePost, `/api/v1/salary-payments/${p.id}/reverse`, who, { method: "POST", body: { reason: "x" }, params: { id: p.id }, idempotencyKey: `pp2-${who.user.id}` }),
        await call(payPreviewGet, `/api/v1/salary-sheets/${s.id}/pay`, who, { params: { id: s.id } }),
        await call(payPost, `/api/v1/salary-sheets/${s.id}/pay`, who, { method: "POST", body: { moneyAccountId: cash.id, date: TODAY }, params: { id: s.id }, idempotencyKey: `pp3-${who.user.id}` }),
        await call(unpaidGet, "/api/v1/salary/unpaid", who),
        await call(salaryApprovalsGet, "/api/v1/salary/approvals", who),
      ].map((r) => r.status);
      expect(st).toEqual(Array(8).fill(403));
    }
    // salary:VIEW alone reads but neither pays nor reverses.
    expect((await call(paymentsGet, "/api/v1/salary-payments", maker)).status).toBe(200);
    expect((await call(paymentGet, `/api/v1/salary-payments/${p.id}`, maker, { params: { id: p.id } })).status).toBe(200);
    expect((await call(paymentsPost, "/api/v1/salary-payments", maker, { method: "POST", body: { sheetLineId: line.id, moneyAccountId: cash.id, amount: "1", date: TODAY }, idempotencyKey: "pp4" })).status).toBe(403);
    expect((await call(paymentReversePost, `/api/v1/salary-payments/${p.id}/reverse`, payer, { method: "POST", body: { reason: "x" }, params: { id: p.id }, idempotencyKey: "pp5" })).status).toBe(403);
  });

  it("payment reversal requests are never in the general approvals lists; the register filters work", async () => {
    const general = await call(approvalsGet, "/api/v1/approvals?pageSize=200", admin);
    expect(general.status).toBe(200);
    expect((general.json.data as { rows: { entity: string }[] }).rows.some((r) => r.entity === "SalaryPayment")).toBe(false);
    const list = await call(paymentsGet, "/api/v1/salary-payments?status=REVERSED&pageSize=200", accountant);
    const rows = (list.json.data as { rows: { status: string }[] }).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.status === "REVERSED")).toBe(true);
    const byMonth = await call(paymentsGet, "/api/v1/salary-payments?month=2026-07&pageSize=200", accountant);
    expect((byMonth.json.data as { rows: { sheet: { month: string } }[] }).rows.every((r) => r.sheet.month === "2026-07-01")).toBe(true);
    // Salary notifications carry no employee names.
    const ns = await prisma.notification.findMany({ where: { type: { in: ["APPROVAL_PENDING", "APPROVAL_DECIDED"] }, link: { startsWith: "/salary" } } });
    expect(ns.length).toBeGreaterThan(0);
    expect(JSON.stringify(ns)).not.toMatch(/Test Employee/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("concurrency", () => {
  it("payment vs whole-sheet reversal: exactly one wins and the state is consistent", async () => {
    await setThreshold("1000000");
    const sheetId = await posted("2026-11");
    const lineA = (await lineOf(sheetId, E.a)).id;
    const rs = await Promise.allSettled([pay(accountant, lineA, "100"), reverseSheet(adminC.auth, sheetId, { reason: "Race" }, meta)]);
    expect(rs.filter((r) => r.status === "fulfilled").length).toBe(1);
    const s = await prisma.salarySheet.findUniqueOrThrow({ where: { id: sheetId } });
    const paid = await prisma.salaryPayment.count({ where: { sheetLineId: lineA } });
    if (s.status === "REVERSED") expect(paid).toBe(0);
    else expect([s.status, paid]).toEqual(["POSTED", 1]);
  });

  it("database: a payment written past the application waits for an uncommitted sheet reversal and is then refused", async () => {
    // Migration 20261221000100: the payment insert takes the sheet row FOR SHARE, so the database itself serializes
    // it against a sheet reversal (sheet row FOR UPDATE). Both sides here bypass the services' locks.
    await setThreshold("1000000");
    const sheetId = await posted("2026-01");
    const lineA = (await lineOf(sheetId, E.a)).id;
    let release!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    let reversalDone!: () => void;
    const reversalWritten = new Promise<void>((r) => { reversalDone = r; });
    const reversal = withTx(async (tx) => {
      const s = await tx.salarySheet.findUniqueOrThrow({ where: { id: sheetId } });
      await tx.$queryRaw`SELECT "id" FROM "salary_sheets" WHERE "id" = ${sheetId} FOR UPDATE`;
      const { reverseJournal } = await import("@/server/posting/journal");
      const rev = await reverseJournal(tx, s.journalEntryId!, { date: dbDate(s.periodEnd), reason: "raw race", userId: adminC.user.id, approvalRequestId: null });
      await tx.salarySheetReversal.create({ data: { reversalNo: `SSR-RAW-${Date.now()}`, sheetId, reason: "raw race", date: s.periodEnd, approvalId: null, createdById: adminC.user.id, journalEntryId: rev.id } });
      await tx.salarySheet.update({ where: { id: sheetId }, data: { status: "REVERSED" } });
      reversalDone();
      await hold; // the reversal has checked "no payment" and is not yet committed
    }, { timeout: 30_000 });
    await reversalWritten;
    let settled = false;
    const payment = rawPayment(lineA, "100", accountant.user.id).finally(() => { settled = true; });
    payment.catch(() => undefined);
    // The payment's insert is waiting on the sheet row lock held by the reversal.
    let waiting = 0;
    for (let i = 0; i < 100 && waiting === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
      waiting = Number((await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*) AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%INSERT INTO "public"."salary_payments"%'`)[0].n);
    }
    expect(waiting).toBe(1);
    expect(settled).toBe(false);
    release();
    await reversal;
    const e = await err(payment);
    expect(e.message).toMatch(/salary is paid only on a line of a posted salary sheet/);
    expect((await prisma.salarySheet.findUniqueOrThrow({ where: { id: sheetId } })).status).toBe("REVERSED");
    expect(await prisma.salaryPayment.count({ where: { sheetLineId: lineA } })).toBe(0);
  });

  it("database: a sheet reversal written past the application waits for an uncommitted payment and is then refused (P3)", async () => {
    const sheetId = await posted("2026-02");
    const lineA = (await lineOf(sheetId, E.a)).id;
    let release!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    let paid!: () => void;
    const paymentWritten = new Promise<void>((r) => { paid = r; });
    const payment = withTx(async (tx) => {
      const line = await tx.salarySheetLine.findUniqueOrThrow({ where: { id: lineA } });
      const id = `sp-6d-race-${Date.now()}`;
      const je = await postJournal(tx, {
        date: TODAY, source: "SALARY_PAYMENT", sourceId: id, narration: "raw race", userId: accountant.user.id,
        lines: [{ account: { key: "PAYROLL_PAYABLE" }, debit: "100", employeeId: line.employeeId }, { account: { id: cash.coaId }, credit: "100", employeeId: line.employeeId }],
      });
      await tx.salaryPayment.create({ data: { id, paymentNo: `SLP-RACE-${id.slice(-6)}`, date: d(TODAY), sheetLineId: lineA, employeeId: line.employeeId, moneyAccountId: cash.id, amount: "100", createdById: accountant.user.id, journalEntryId: je.id } });
      paid();
      await hold; // the payment holds the sheet row FOR SHARE and is not yet committed
    }, { timeout: 30_000 });
    await paymentWritten;
    let settled = false;
    const reversal = withTx(async (tx) => {
      const s = await tx.salarySheet.findUniqueOrThrow({ where: { id: sheetId } });
      await tx.$queryRaw`SELECT "id" FROM "salary_sheets" WHERE "id" = ${sheetId} FOR UPDATE`;
      const { reverseJournal } = await import("@/server/posting/journal");
      const rev = await reverseJournal(tx, s.journalEntryId!, { date: dbDate(s.periodEnd), reason: "raw race", userId: adminC.user.id, approvalRequestId: null });
      await tx.salarySheetReversal.create({ data: { reversalNo: `SSR-RAW-${Date.now()}`, sheetId, reason: "raw race", date: s.periodEnd, approvalId: null, createdById: adminC.user.id, journalEntryId: rev.id } });
      await tx.salarySheet.update({ where: { id: sheetId }, data: { status: "REVERSED" } });
    }, { timeout: 30_000 }).finally(() => { settled = true; });
    reversal.catch(() => undefined);
    let waiting = 0;
    for (let i = 0; i < 100 && waiting === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
      waiting = Number((await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*) AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%FROM "salary_sheets"%FOR UPDATE%'`)[0].n);
    }
    expect(waiting).toBe(1);
    expect(settled).toBe(false);
    release();
    await payment;
    const e = await err(reversal);
    expect(e.message).toMatch(/DMS_SALARY_SHEET_PAID/);
    expect((await prisma.salarySheet.findUniqueOrThrow({ where: { id: sheetId } })).status).toBe("POSTED");
    expect(await prisma.salaryPayment.count({ where: { sheetLineId: lineA } })).toBe(1);
  });

  it("two reversals of one payment: exactly one", async () => {
    const sheetId = (await prisma.salarySheet.findFirstOrThrow({ where: { month: d("2026-08-01") } })).id;
    const p = await pay(accountant, (await lineOf(sheetId, E.a)).id, "50");
    const rs = await Promise.allSettled([reversePayment(adminB.auth, p.id, { reason: "One" }, meta), reversePayment(adminC.auth, p.id, { reason: "Two" }, meta)]);
    expect(rs.filter((r) => r.status === "fulfilled").length).toBe(1);
    expect(await prisma.salaryPaymentReversal.count({ where: { paymentId: p.id } })).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("db:verify", () => {
  const tamper = (table: string, sql: string) => ownerDb.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
    await tx.$executeRawUnsafe(sql);
    await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
  });
  const PAY = "Salary payments: one matching journal each, on a posted sheet line, dated on or after the month's end, never above the line's net, never recorded by the payee's own login";
  const REV = "Salary payment reversals: mirror journal; above the limit approved by a second person; never by the recorder or the payee's login";
  const report = async (name: string) => (await runChecks(url)).find((r) => r.name === name)!;

  it("reports a payment above the line's net and a reversal by the recorder, written past the triggers", async () => {
    expect((await report(PAY)).ok).toBe(true);
    expect((await report(REV)).ok).toBe(true);
    const line = await prisma.salarySheetLine.findFirstOrThrow({ where: { employeeId: E.a, sheet: { month: d("2026-07-01") } } });
    await tamper("salary_sheet_lines", `UPDATE "salary_sheet_lines" SET "gross" = "gross" - 1, "net" = "net" - 1 WHERE "id" = '${line.id}'`);
    try {
      const r = await report(PAY);
      expect(r.ok).toBe(false);
    } finally {
      await tamper("salary_sheet_lines", `UPDATE "salary_sheet_lines" SET "gross" = '${line.gross.toString()}', "net" = '${line.net.toString()}' WHERE "id" = '${line.id}'`);
    }
    const rev = await prisma.salaryPaymentReversal.findFirstOrThrow({ where: { approvalId: null }, include: { payment: true } });
    await tamper("salary_payment_reversals", `UPDATE "salary_payment_reversals" SET "createdById" = '${rev.payment.createdById}' WHERE "id" = '${rev.id}'`);
    try {
      const r = await report(REV);
      expect(r.ok).toBe(false);
      expect(r.problems.join(" | ")).toContain(rev.reversalNo);
    } finally {
      await tamper("salary_payment_reversals", `UPDATE "salary_payment_reversals" SET "createdById" = '${rev.createdById}' WHERE "id" = '${rev.id}'`);
    }
    expect((await report(PAY)).ok).toBe(true);
    expect((await report(REV)).ok).toBe(true);
  });

  it("every check passes after the whole workflow", async () => {
    const results = await runChecks(url);
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.length).toBe(62); // + 1 Phase 6 attachment check + 2 Phase 6 reversal checks // + 2 Phase 5 Step 7 messaging checks + 8 Phase 5 Step 9 field-cash, assignment and opt-out checks + 1 Step 10a commission payment reversal check + 1 Phase 6 database role check
  });
});
