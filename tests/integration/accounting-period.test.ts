/**
 * Phase 4 step 9 (M7; owner decisions D2, D13, D14, D15; C4, C6) and the owner's Step 9 safety
 * requirements (16-12-2026): period lock, two-person unlock, year-end close, closed-year protection,
 * audit trail, concurrency and rollback. Numbers in the test names refer to the owner's required tests.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { blockers, closeCheck, decideClose, lockPeriod, requestClose, requestUnlock } from "@/server/modules/accounting/period";
import { decide } from "@/server/modules/approvals/decide";
import { recordExpenseIncome } from "@/server/modules/accounting/expenses";
import { createVoucher, deleteVoucher, postVoucher } from "@/server/modules/accounting/vouchers";
import { reverseDocument } from "@/server/modules/accounting/reversals";
import { profitLoss, balanceSheet } from "@/server/modules/accounting/statements";
import { submitImport, uploadImport } from "@/server/modules/imports/service";
import { postJournal, reverseJournal } from "@/server/posting/journal";
import { accountBalance } from "@/server/posting/ledger";
import { systemAccount } from "@/server/posting/accounts";
import { POST as lockPost } from "@/app/api/v1/financial-years/[id]/lock/route";
import { POST as unlockPost } from "@/app/api/v1/financial-years/[id]/unlock-requests/route";
import { POST as closePost } from "@/app/api/v1/financial-years/[id]/close-requests/route";
import { GET as closeCheckGet } from "@/app/api/v1/financial-years/[id]/close-check/route";
import { runChecks } from "../../scripts/verify-ledgers";
import { call } from "../http";
import { freshDb, fundAccount, meta, receiveStock, makeProduct, superAdmin, userWithCustomRole, userWithRole } from "../helpers";

type Who = Awaited<ReturnType<typeof userWithRole>>;
let admin1: Who, admin2: Who, admin3: Who, accountant: Who, accountant2: Who, manager: Who, deo: Who, custom: Who;
let curId: string, pastId: string, cashId: string;
const acc: Record<string, string> = {};
let officeCat: string, incomeCat: string;

const fy = (id: string) => prisma.financialYear.findUniqueOrThrow({ where: { id } });
const lockedThrough = async (id: string) => (await fy(id)).lockedThrough?.toISOString().slice(0, 10) ?? null;
const auditActions = async (id: string) => (await prisma.auditLog.findMany({ where: { entity: "FinancialYear", entityId: id }, orderBy: { createdAt: "asc" } })).map((a) => a.action);
const bal = async (key: string) => (await accountBalance(prisma, (await systemAccount(prisma, key as never)).id)).toFixed(2);
const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
const lock = (who: Who, id: string, date: string) => lockPeriod(who.auth, id, { lockedThrough: date }, meta);
const expense = (date: string, amount: string) => recordExpenseIncome(accountant.auth, "EXPENSE", { date, categoryId: officeCat, moneyAccountId: cashId, amount }, meta);
const pendingFor = (entityId: string, type: string) => prisma.approvalRequest.findFirstOrThrow({ where: { entityId, type: type as never, status: "PENDING" } });
const drawingsVoucher = (date: string, amount: string) => createVoucher(accountant.auth, { type: "PAYMENT", date, narration: "Owner drawings", lines: [{ accountId: acc.drawings, debit: amount, credit: "0" }, { accountId: acc.cash, debit: "0", credit: amount }] }, meta);

beforeAll(async () => {
  await freshDb();
  await superAdmin();
  admin1 = await userWithRole("SUPER_ADMIN");
  admin2 = await userWithRole("ADMIN");
  admin3 = await userWithRole("ADMIN");
  accountant = await userWithRole("ACCOUNTANT");
  accountant2 = await userWithRole("ACCOUNTANT");
  manager = await userWithRole("MANAGER");
  deo = await userWithRole("DATA_ENTRY_OPERATOR");
  // A custom role holding every relevant permission is still not an Admin (D13).
  custom = await userWithCustomRole("FINANCE_HEAD", [["accounting", "VIEW"], ["accounting", "CREATE"], ["accounting", "POST"], ["accounting", "APPROVE"], ["approvals", "VIEW"], ["approvals", "APPROVE"], ["settings", "VIEW"], ["settings", "EDIT"], ["settings", "APPROVE"]]);
  curId = (await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } })).id;
  pastId = (await prisma.financialYear.create({ data: { name: "FY 2025-26", startDate: new Date("2025-07-01T00:00:00Z"), endDate: new Date("2026-06-30T00:00:00Z") } })).id;
  for (const [k, key] of Object.entries({ cash: "CASH", drawings: "DRAWINGS", capital: "CAPITAL", re: "RETAINED_EARNINGS", obe: "OPENING_EQUITY" })) acc[k] = (await systemAccount(prisma, key as never)).id;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { coaId: acc.cash } })).id;
  officeCat = (await prisma.expenseCategory.findFirstOrThrow({ orderBy: { name: "asc" } })).id;
  incomeCat = (await prisma.incomeCategory.findFirstOrThrow({ orderBy: { name: "asc" } })).id;
  // FY 2025-26: opening cash (3900 stays non-zero: test 14), income, expense and drawings.
  await fundAccount(cashId, "500000", "2025-07-01");
  await recordExpenseIncome(accountant.auth, "INCOME", { date: "2026-01-10", categoryId: incomeCat, moneyAccountId: cashId, amount: "30000" }, meta);
  await expense("2026-02-10", "12000");
  const d = await drawingsVoucher("2026-03-10", "5000");
  await postVoucher(accountant.auth, d.id, {}, meta);
  // Current year activity.
  await expense("2026-08-05", "1000");
});

describe("period lock (D2, C4)", () => {
  it("1. an accounting approver locks the period; it is audited", async () => {
    await expect(lock(accountant, curId, "2026-08-31")).resolves.toMatchObject({ lockedThrough: "2026-08-31" });
    const f = await fy(curId);
    expect(f.lockedById).toBe(accountant.user.id);
    expect(f.lockedAt).not.toBeNull();
    const a = await prisma.auditLog.findFirstOrThrow({ where: { entity: "FinancialYear", entityId: curId, action: "PERIOD_LOCK" } });
    expect(a).toMatchObject({ userId: accountant.user.id, after: { lockedThrough: "2026-08-31", financialYear: f.name } });
    // API with the idempotency key.
    const res = await call(lockPost, `/api/v1/financial-years/${curId}/lock`, accountant, { method: "POST", body: { lockedThrough: "2026-08-31" }, params: { id: curId }, idempotencyKey: "lock-same-0001" });
    expect(res.status).toBe(422);
  });

  it("2. a user without accounting:APPROVE cannot lock (service, API and database); the refusal is audited", async () => {
    await expect(lock(manager, curId, "2026-09-05")).rejects.toThrow(/accounting approve permission/);
    expect(await lockedThrough(curId)).toBe("2026-08-31");
    expect(await prisma.auditLog.count({ where: { entityId: curId, action: "PERIOD_LOCK_REFUSED", userId: manager.user.id } })).toBe(1);
    for (const who of [manager, deo]) {
      const r = await call(lockPost, `/api/v1/financial-years/${curId}/lock`, who, { method: "POST", body: { lockedThrough: "2026-09-05" }, params: { id: curId }, idempotencyKey: `lock-${who.user.id}`.slice(0, 40) });
      expect(r.status).toBe(403);
    }
    await expect(prisma.financialYear.update({ where: { id: curId }, data: { lockedThrough: new Date("2026-09-05T00:00:00Z"), lockedById: manager.user.id } })).rejects.toThrow(/DMS_FORBIDDEN/);
  });

  it("3. a draft or a pending approval dated inside the lock blocks it, with nothing changed", async () => {
    const draft = await createVoucher(accountant.auth, { type: "JOURNAL", date: "2026-09-10", narration: "Draft JV", lines: [{ accountId: acc.drawings, debit: "10", credit: "0" }, { accountId: acc.capital, debit: "0", credit: "10" }] }, meta);
    const jv = await createVoucher(accountant.auth, { type: "JOURNAL", date: "2026-09-12", narration: "JV on 3900", lines: [{ accountId: acc.obe, debit: "10", credit: "0" }, { accountId: acc.capital, debit: "0", credit: "10" }] }, meta);
    expect(await postVoucher(accountant.auth, jv.id, {}, meta)).toMatchObject({ status: "PENDING_APPROVAL" });
    const big = await expense("2026-09-05", "60000");
    const rev = await reverseDocument(accountant.auth, "Expense", big.id, { reason: "Duplicate bill" }, meta);
    expect(rev.status).toBe("PENDING_APPROVAL");

    const err = await lock(accountant, curId, "2026-09-30").catch((e) => e);
    expect(err.message).toMatch(/Cannot lock through 30-09-2026: 3 item\(s\) still open/);
    expect((err.details.blockers as { kind: string }[]).map((b) => b.kind).sort()).toEqual(["Draft voucher", "Reversal waiting for approval", "Voucher waiting for approval"]);
    expect(await lockedThrough(curId)).toBe("2026-08-31");
    // The database refuses the same, whatever writes it.
    await expect(prisma.financialYear.update({ where: { id: curId }, data: { lockedThrough: new Date("2026-09-30T00:00:00Z"), lockedById: accountant.user.id } })).rejects.toThrow(/DMS_LOCK_BLOCKED/);
    // A lock that stops before them is fine.
    await lock(accountant, curId, "2026-09-04");

    // Clear them: delete the draft, reject the JV (back to draft, then delete), reject the reversal.
    await deleteVoucher(accountant.auth, draft.id, meta);
    await decide(accountant2.auth, (await pendingFor(jv.id, "JOURNAL_VOUCHER")).id, "REJECTED", "Not needed", meta);
    await deleteVoucher(accountant.auth, jv.id, meta);
    await decide(accountant2.auth, (await pendingFor(big.id, "REVERSAL")).id, "REJECTED", "Bill is right", meta);
    expect(await blockers(prisma, curId, "2026-09-30")).toEqual([]);
    await lock(accountant, curId, "2026-09-30");
  });

  it("4. the lock date never moves back by the lock action, nor by a direct update", async () => {
    await expect(lock(accountant, curId, "2026-09-15")).rejects.toThrow(/only moves forward/);
    await expect(lock(accountant, curId, "2026-09-30")).rejects.toThrow(/already locked through 30-09-2026/);
    await expect(prisma.financialYear.update({ where: { id: curId }, data: { lockedThrough: new Date("2026-09-15T00:00:00Z") } })).rejects.toThrow(/DMS_ADMIN_ONLY/);
    await expect(prisma.financialYear.update({ where: { id: curId }, data: { lockedThrough: null } })).rejects.toThrow(/DMS_ADMIN_ONLY/);
    expect(await lockedThrough(curId)).toBe("2026-09-30");
  });

  it("5. the lock date is never after today nor outside the year", async () => {
    await expect(lock(accountant, curId, "2026-12-31")).rejects.toThrow(/cannot be after today/);
    await expect(lock(accountant, pastId, "2026-07-05")).rejects.toThrow(/must be inside FY 2025-26/);
    await expect(lock(accountant, curId, "2026-06-30")).rejects.toThrow(/must be inside/);
    await expect(prisma.financialYear.update({ where: { id: curId }, data: { lockedThrough: new Date("2027-01-31T00:00:00Z"), lockedById: accountant.user.id } })).rejects.toThrow(/DMS_FY_PROTECTED/);
    expect(await lockedThrough(curId)).toBe("2026-09-30");
  });

  it("6. every posting path refuses a date inside the lock; a reversal of a locked document posts on an open date (D8)", async () => {
    const locked = /locked through 30-09-2026/;
    await expect(expense("2026-09-20", "100")).rejects.toThrow(locked);
    await expect(recordExpenseIncome(accountant.auth, "INCOME", { date: "2026-09-20", categoryId: incomeCat, moneyAccountId: cashId, amount: "100" }, meta)).rejects.toThrow(locked);
    const v = await drawingsVoucher("2026-09-20", "100"); // a draft may carry the date; it can never post
    await expect(postVoucher(accountant.auth, v.id, {}, meta)).rejects.toThrow(locked);
    await deleteVoucher(accountant.auth, v.id, meta);
    const p = await makeProduct();
    await expect(receiveStock(p.id, "1", "10", "2026-09-20")).rejects.toThrow(locked);
    await prisma.purchaseItem.deleteMany({ where: { purchase: { status: "DRAFT" } } });
    await prisma.purchase.deleteMany({ where: { status: "DRAFT" } });
    await expect(fundAccount(cashId, "1", "2026-09-01")).rejects.toThrow(/DMS_PERIOD_LOCKED|locked through/);
    // An opening import dated inside the lock cannot be approved.
    await prisma.customer.create({ data: { code: "CL1", name: "Locked Customer", mobile: "01811111119", type: "RETAIL", defaultTier: "RETAIL" } });
    const job = await uploadImport(admin1.auth, { type: "CUSTOMER_OPENING_BALANCES", fileName: "c.csv", date: "2026-09-01", buf: Buffer.from("Customer Code,Amount\nCL1,100\n") }, meta);
    await expect(submitImport(admin1.auth, job.id, meta).then(async () => decide(accountant.auth, (await pendingFor(job.id, "OPENING_BALANCE_IMPORT")).id, "APPROVED", null, meta))).rejects.toThrow(locked);
    const pendingImport = await prisma.approvalRequest.findFirst({ where: { entityId: job.id, status: "PENDING" } });
    if (pendingImport) await decide(accountant.auth, pendingImport.id, "REJECTED", "Wrong date", meta);
    // A year-end closing entry without the approved close.
    await expect(withTx((tx) => postJournal(tx, { date: "2027-06-30", source: "YEAR_END_CLOSE", narration: "fake close", userId: admin1.user.id, lines: [{ account: { id: acc.re }, debit: "1" }, { account: { id: acc.capital }, credit: "1" }] }))).rejects.toThrow(/DMS_FY_PROTECTED|DMS_ADMIN_ONLY|DMS_APPROVAL_REQUIRED/);
    // Reversal of the 05-08-2026 expense (inside the lock): D8 dates it today, in the open period.
    const e = await prisma.expense.findFirstOrThrow({ where: { date: new Date("2026-08-05T00:00:00Z") } });
    const r = await reverseDocument(accountant.auth, "Expense", e.id, { reason: "Wrong category" }, meta);
    expect(r).toMatchObject({ status: "REVERSED" });
    expect(r.status === "REVERSED" && r.date > "2026-09-30").toBe(true);
  });

  it("7. the database refuses a direct entry inside the lock", async () => {
    await expect(prisma.journalEntry.create({ data: { entryNo: "RAW-P9", date: new Date("2026-09-01T00:00:00Z"), financialYearId: curId, source: "EXPENSE", narration: "raw", totalDebit: "1", totalCredit: "1", createdById: admin1.user.id } }))
      .rejects.toThrow(/DMS_PERIOD_LOCKED/);
  });
});

describe("period unlock: two Admin / Super Admin users (D13)", () => {
  it("8. only an Admin or Super Admin can ask; custom roles and other permissions cannot", async () => {
    await expect(requestUnlock(accountant.auth, curId, { lockedThrough: "2026-08-31", reason: "Late bill" }, meta)).rejects.toThrow(/Only an Admin or Super Admin/);
    await expect(requestUnlock(custom.auth, curId, { lockedThrough: "2026-08-31", reason: "Late bill" }, meta)).rejects.toThrow(/Only an Admin or Super Admin/);
    expect(await prisma.auditLog.count({ where: { entityId: curId, action: "PERIOD_UNLOCK_REQUEST_REFUSED" } })).toBe(2);
    const r = await call(unlockPost, `/api/v1/financial-years/${curId}/unlock-requests`, manager, { method: "POST", body: { lockedThrough: "2026-08-31", reason: "x" }, params: { id: curId }, idempotencyKey: "unlock-mgr-0001" });
    expect(r.status).toBe(403);
    const c = await call(unlockPost, `/api/v1/financial-years/${curId}/unlock-requests`, custom, { method: "POST", body: { lockedThrough: "2026-08-31", reason: "x" }, params: { id: curId }, idempotencyKey: "unlock-cus-0001" });
    expect(c.status).toBe(403);
    // Directly in the database: a request raised by a non-Admin is refused.
    await expect(prisma.approvalRequest.create({ data: { type: "PERIOD_UNLOCK", entity: "FinancialYear", entityId: curId, reason: "raw", requestedById: accountant.user.id, payload: { lockedThrough: "2026-08-31" } } }))
      .rejects.toThrow(/DMS_ADMIN_ONLY/);
    // Nor can a custom role take the Admin code.
    const role = await prisma.role.findUniqueOrThrow({ where: { code: "FINANCE_HEAD" } });
    await expect(prisma.role.update({ where: { id: role.id }, data: { code: "ADMIN" } })).rejects.toThrow(/DMS_ROLE_PROTECTED/);
  });

  it("9-10. the requester cannot approve; nothing changes until a second Admin approves", async () => {
    await expect(requestUnlock(admin1.auth, curId, { lockedThrough: "2026-10-31", reason: "x" }, meta)).rejects.toThrow(/before the current lock date/);
    const r = await requestUnlock(admin1.auth, curId, { lockedThrough: "2026-08-31", reason: "Supplier bill of 10-09-2026 arrived late" }, meta);
    await expect(requestUnlock(admin2.auth, curId, { lockedThrough: "2026-08-15", reason: "x" }, meta)).rejects.toThrow(/already waiting/);
    expect(await lockedThrough(curId)).toBe("2026-09-30");
    await expect(decide(admin1.auth, r.approvalId, "APPROVED", null, meta)).rejects.toThrow(/own request/);
    await expect(decide(accountant.auth, r.approvalId, "APPROVED", null, meta)).rejects.toThrow(/Only an Admin or Super Admin/);
    await expect(decide(custom.auth, r.approvalId, "APPROVED", null, meta)).rejects.toThrow(/Only an Admin or Super Admin/);
    // The pending request cannot be used directly in the database.
    await expect(prisma.financialYear.update({ where: { id: curId }, data: { lockedThrough: new Date("2026-08-31T00:00:00Z"), lastUnlockApprovalId: r.approvalId } })).rejects.toThrow(/DMS_ADMIN_ONLY/);
    expect(await lockedThrough(curId)).toBe("2026-09-30");
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: r.approvalId } })).status).toBe("PENDING");

    await decide(admin2.auth, r.approvalId, "APPROVED", "Checked the bill", meta);
    expect(await lockedThrough(curId)).toBe("2026-08-31");
    expect(await prisma.financialYearUnlock.findUniqueOrThrow({ where: { approvalId: r.approvalId } })).toMatchObject({ financialYearId: curId });
    const a = await prisma.auditLog.findFirstOrThrow({ where: { entityId: curId, action: "PERIOD_UNLOCK" } });
    expect(a.after).toMatchObject({ lockedThrough: "2026-08-31", requestedById: admin1.user.id, approvedById: admin2.user.id, reason: "Supplier bill of 10-09-2026 arrived late" });
    expect(a.before).toMatchObject({ lockedThrough: "2026-09-30" });

    // A rejection needs a reason and is audited; nothing changes.
    await lock(accountant, curId, "2026-09-30");
    const r2 = await requestUnlock(admin2.auth, curId, { lockedThrough: "", reason: "Remove the lock" }, meta);
    await expect(decide(admin3.auth, r2.approvalId, "REJECTED", "", meta)).rejects.toThrow(/reason for the rejection/);
    await decide(admin3.auth, r2.approvalId, "REJECTED", "Not justified", meta);
    expect(await lockedThrough(curId)).toBe("2026-09-30");
    expect(await auditActions(curId)).toEqual(expect.arrayContaining(["PERIOD_UNLOCK_REQUEST", "PERIOD_UNLOCK", "PERIOD_UNLOCK_REJECTED", "PERIOD_LOCK_REFUSED"]));
    // Audit records cannot be edited or deleted.
    const any = await prisma.auditLog.findFirstOrThrow({ where: { entityId: curId } });
    await expect(ownerDb.auditLog.update({ where: { id: any.id }, data: { action: "X" } })).rejects.toThrow();
    await expect(ownerDb.auditLog.delete({ where: { id: any.id } })).rejects.toThrow();
  });
});

describe("year-end close (D13, D15, C6)", () => {
  it("12. the close is refused while a precondition fails; the refusal is audited", async () => {
    const before = await closeCheck(prisma, pastId);
    expect(before.ready).toBe(false);
    expect(before.checks.find((c) => c.key === "locked")!.ok).toBe(false);
    await expect(requestClose(admin1.auth, pastId, { reason: "Year end" }, meta)).rejects.toThrow(/cannot be closed yet: the books are locked through the last day/);
    expect(await prisma.auditLog.count({ where: { entityId: pastId, action: "YEAR_END_CLOSE_REQUEST_REFUSED" } })).toBe(1);
    await expect(requestClose(accountant.auth, pastId, { reason: "Year end" }, meta)).rejects.toThrow(/Only an Admin or Super Admin/);
    // The current year: no next year, earlier year still open.
    const cur = await closeCheck(prisma, curId);
    expect(cur.checks.filter((c) => !c.ok).map((c) => c.key).sort()).toEqual(["earlier", "locked", "next"]);

    await lock(accountant, pastId, "2026-06-30");
    // A draft dated in the year (drafts may carry a locked date; they never post) blocks the close.
    const d = await drawingsVoucher("2026-05-01", "10");
    const blocked = await closeCheck(prisma, pastId);
    expect(blocked.checks.find((c) => c.key === "pending")!.ok).toBe(false);
    await expect(requestClose(admin1.auth, pastId, { reason: "Year end" }, meta)).rejects.toThrow(/no draft or pending approval/);
    await deleteVoucher(accountant.auth, d.id, meta);
    const api = await call(closeCheckGet, `/api/v1/financial-years/${pastId}/close-check`, manager, { params: { id: pastId } });
    expect(api.status).toBe(200);
    expect((await call(closeCheckGet, `/api/v1/financial-years/${pastId}/close-check`, deo, { params: { id: pastId } })).status).toBe(403);
  });

  it("14. a non-zero 3900 is only a warning", async () => {
    const c = await closeCheck(prisma, pastId);
    expect(c.ready).toBe(true);
    expect(c.warnings).toHaveLength(1);
    expect(c.warnings[0]).toMatch(/Opening Balance Equity \(3900\)/);
    expect(c.preview).toMatchObject({ netProfit: "18000.00", drawings: "5000.00" });
  });

  it("16. a close that fails at approval leaves nothing behind", async () => {
    const r = await requestClose(admin1.auth, pastId, { reason: "Year end" }, meta);
    expect(r.warnings).toHaveLength(1);
    await expect(requestClose(admin2.auth, pastId, { reason: "Again" }, meta)).rejects.toThrow(/already waiting/);
    // A draft appears in the year after the request: the approval re-checks and refuses, atomically.
    const d = await drawingsVoucher("2026-06-15", "10");
    await expect(decide(admin2.auth, r.approvalId, "APPROVED", null, meta)).rejects.toThrow(/cannot be closed/);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: r.approvalId } })).status).toBe("PENDING");
    expect((await fy(pastId)).isClosed).toBe(false);
    expect(await prisma.journalEntry.count({ where: { source: "YEAR_END_CLOSE" } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { entityId: pastId, action: "YEAR_END_CLOSE_REFUSED" } })).toBe(1);
    await deleteVoucher(accountant.auth, d.id, meta);

    // In the database: a closing entry that does not close its year cannot commit.
    await expect(withTx(async (tx) => {
      await tx.$executeRaw`UPDATE "approval_requests" SET "status" = 'APPROVED', "decidedById" = ${admin2.user.id}, "decidedAt" = now() WHERE "id" = ${r.approvalId}`;
      await postJournal(tx, { date: "2026-06-30", source: "YEAR_END_CLOSE", sourceId: pastId, narration: "partial", userId: admin2.user.id, approvalRequestId: r.approvalId, lines: [{ account: { id: acc.re }, debit: "1" }, { account: { id: acc.capital }, credit: "1" }] });
    })).rejects.toThrow(/DMS_ADMIN_ONLY|DMS_CLOSE_INCOMPLETE/);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: r.approvalId } })).status).toBe("PENDING");
    expect(await prisma.journalEntry.count({ where: { source: "YEAR_END_CLOSE" } })).toBe(0);
    // Nor can the year be marked closed while its income and expense still carry balances.
    await expect(withTx(async (tx) => {
      await tx.$executeRaw`UPDATE "approval_requests" SET "status" = 'APPROVED', "decidedById" = ${admin2.user.id}, "decidedAt" = now() WHERE "id" = ${r.approvalId}`;
      await tx.financialYear.update({ where: { id: pastId }, data: { isClosed: true, closeApprovalId: r.approvalId, closedAt: new Date(), closedById: admin2.user.id } });
    })).rejects.toThrow(/DMS_CLOSE_INCOMPLETE/);
    expect((await fy(pastId)).isClosed).toBe(false);
  });

  it("9, 13, 15. requester cannot approve; concurrent approvals close once; income/expense to Retained Earnings and Drawings to Capital", async () => {
    const req = await pendingFor(pastId, "YEAR_END_CLOSE");
    await expect(decide(admin1.auth, req.id, "APPROVED", null, meta)).rejects.toThrow(/own request/);
    await expect(decide(accountant.auth, req.id, "APPROVED", null, meta)).rejects.toThrow(/Only an Admin or Super Admin/);
    const capitalBefore = await bal("CAPITAL");

    const results = await Promise.allSettled([
      decide(admin2.auth, req.id, "APPROVED", null, meta),
      decide(admin3.auth, req.id, "APPROVED", null, meta),
    ]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.journalEntry.count({ where: { source: "YEAR_END_CLOSE" } })).toBe(1);

    const f = await fy(pastId);
    expect(f).toMatchObject({ isClosed: true, closeApprovalId: req.id });
    const entry = await prisma.journalEntry.findFirstOrThrow({ where: { source: "YEAR_END_CLOSE" }, include: { lines: { include: { account: true } } } });
    expect(entry.date.toISOString().slice(0, 10)).toBe("2026-06-30");
    expect(entry.approvalRequestId).toBe(req.id);
    const byCode = Object.fromEntries(entry.lines.map((l) => [l.account.systemKey ?? l.account.code, [l.debit.toFixed(2), l.credit.toFixed(2)]]));
    expect(byCode.RETAINED_EARNINGS).toEqual(["0.00", "18000.00"]);
    expect(byCode.DRAWINGS).toEqual(["0.00", "5000.00"]);
    expect(byCode.CAPITAL).toEqual(["5000.00", "0.00"]);
    expect(await bal("DRAWINGS")).toBe("0.00");
    expect(await bal("RETAINED_EARNINGS")).toBe("18000.00"); // on its normal (credit) side
    expect(Number(await bal("CAPITAL")) - Number(capitalBefore)).toBe(-5000); // drawings reduce capital

    // The year's P&L still shows its profit; the balance sheet balances with no unclosed profit for it.
    expect((await profitLoss("2025-07-01", "2026-06-30")).netProfit).toBe("18000.00");
    const bs = await balanceSheet("2026-06-30");
    expect(bs.balanced).toBe(true);
    expect(bs.equity.profitNotClosed).toBe("0.00");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: pastId, action: "YEAR_END_CLOSE" } });
    expect(audit.after).toMatchObject({ requestedById: admin1.user.id, closingEntryNo: entry.entryNo, netProfit: "18000.00", drawingsToCapital: "5000.00" });
    await ledgersOk();
  });

  it("11. a closed year never reopens and takes no posting, edit or reversal", async () => {
    await expect(prisma.financialYear.update({ where: { id: pastId }, data: { isClosed: false } })).rejects.toThrow(/DMS_FY_CLOSED_FINAL/);
    await expect(prisma.financialYear.update({ where: { id: pastId }, data: { closedAt: null } })).rejects.toThrow(/DMS_FY_CLOSED_FINAL/);
    await expect(requestUnlock(admin1.auth, pastId, { lockedThrough: "2026-01-31", reason: "Reopen" }, meta)).rejects.toThrow(/closed and can never be reopened/);
    await expect(lock(accountant, pastId, "2026-06-30")).rejects.toThrow(/is closed/);
    await expect(requestClose(admin1.auth, pastId, { reason: "Again" }, meta)).rejects.toThrow(/cannot be closed yet/);
    await expect(expense("2026-03-01", "10")).rejects.toThrow(/closed/);
    // Reversal of a document of the closed year: service and database.
    const e = await prisma.expense.findFirstOrThrow({ where: { date: new Date("2026-02-10T00:00:00Z") } });
    await expect(reverseDocument(accountant.auth, "Expense", e.id, { reason: "Late fix" }, meta)).rejects.toThrow(/closed; it cannot be reversed/);
    await expect(prisma.journalEntry.update({ where: { id: e.journalEntryId }, data: { status: "REVERSED" } })).rejects.toThrow(/DMS_PERIOD_LOCKED/);
    await expect(withTx((tx) => reverseJournal(tx, e.journalEntryId, { date: "2026-12-01", reason: "raw", userId: admin1.user.id }))).rejects.toThrow(/closed/);
    // Historical lines stay untouched.
    const line = await prisma.journalLine.findFirstOrThrow({ where: { journalEntryId: e.journalEntryId } });
    await expect(ownerDb.journalLine.update({ where: { id: line.id }, data: { memo: "changed" } })).rejects.toThrow(/DMS_IMMUTABLE|immutable/i);
    // Next year's opening position comes from the journal (D14): cash carries over.
    // 500,000 opening + 30,000 income − 12,000 expense − 5,000 drawings (FY 2025-26)
    // − 1,000 expense (reversed: + 1,000) − 60,000 expense (its reversal was rejected) in the current year.
    expect(await bal("CASH")).toBe("453000.00");
  });
});

describe("15. concurrency", () => {
  it("two locks at once: the later date wins, the lock only moves forward", async () => {
    const res = await Promise.allSettled([lock(accountant, curId, "2026-10-31"), lock(accountant2, curId, "2026-11-15")]);
    expect(res.some((r) => r.status === "fulfilled")).toBe(true);
    for (const r of res) if (r.status === "rejected") expect(String(r.reason.message)).toMatch(/only moves forward|already locked/);
    expect(await lockedThrough(curId)).toBe("2026-11-15");
  });

  it("two Admins approving the same unlock at once: applied once", async () => {
    const r = await requestUnlock(admin1.auth, curId, { lockedThrough: "2026-10-15", reason: "Correction" }, meta);
    const res = await Promise.allSettled([decide(admin2.auth, r.approvalId, "APPROVED", null, meta), decide(admin3.auth, r.approvalId, "APPROVED", null, meta)]);
    expect(res.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await lockedThrough(curId)).toBe("2026-10-15");
    expect(await prisma.financialYearUnlock.count({ where: { financialYearId: curId } })).toBe(2);
  });

  it("a posting in flight finishes before the lock; a posting after the lock is refused", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let started!: () => void;
    const written = new Promise<void>((r) => { started = r; });
    let posted = false;
    const posting = withTx(async (tx) => {
      await postJournal(tx, { date: "2026-11-20", source: "OPENING_BALANCE", narration: "in flight", userId: accountant.user.id, lines: [{ account: { id: acc.drawings }, debit: "1" }, { account: { id: acc.cash }, credit: "1" }] });
      started();
      await gate;
      posted = true;
    });
    await Promise.race([written, posting]); // the entry is written, not yet committed (however slow the machine is)
    const locking = lock(accountant, curId, "2026-11-25");
    await new Promise((r) => setTimeout(r, 300));
    expect(await lockedThrough(curId)).toBe("2026-10-15"); // the lock waits for the posting
    release();
    await posting;
    await locking;
    expect(posted).toBe(true);
    expect(await lockedThrough(curId)).toBe("2026-11-25");
    await expect(withTx((tx) => postJournal(tx, { date: "2026-11-20", source: "OPENING_BALANCE", narration: "late", userId: accountant.user.id, lines: [{ account: { id: acc.drawings }, debit: "1" }, { account: { id: acc.cash }, credit: "1" }] })))
      .rejects.toThrow(/locked through 25-11-2026/);
  });

  it("a lock in flight makes a posting that waits on it see the new date", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let started!: () => void;
    const written = new Promise<void>((r) => { started = r; });
    const locking = withTx(async (tx) => {
      await tx.financialYear.update({ where: { id: curId }, data: { lockedThrough: new Date("2026-11-30T00:00:00Z"), lockedById: accountant.user.id, lockedAt: new Date() } });
      started();
      await gate;
    });
    await Promise.race([written, locking]);
    // The service's own check reads the committed lock (25-11); the database trigger waits for the lock and refuses.
    const posting = withTx((tx) => postJournal(tx, { date: "2026-11-28", source: "OPENING_BALANCE", narration: "racing", userId: accountant.user.id, lines: [{ account: { id: acc.drawings }, debit: "1" }, { account: { id: acc.cash }, credit: "1" }] }));
    await new Promise((r) => setTimeout(r, 300));
    release();
    await locking;
    await expect(posting).rejects.toThrow(/DMS_PERIOD_LOCKED|locked through 30-11-2026/);
    expect(await prisma.journalEntry.count({ where: { narration: "racing" } })).toBe(0);
    await ledgersOk();
  });
});

describe("decideClose guards", () => {
  it("refuses a decision by a non-Admin even through the module", async () => {
    const r = await withTx((tx) => tx.approvalRequest.create({ data: { type: "YEAR_END_CLOSE", entity: "FinancialYear", entityId: curId, reason: "t", requestedById: admin1.user.id } }));
    await expect(decideClose(accountant.auth, r.id, "APPROVED", null, meta)).rejects.toThrow(/Only an Admin or Super Admin/);
    await decide(admin2.auth, r.id, "REJECTED", "Not now", meta);
    expect((await fy(curId)).isClosed).toBe(false);
  });

  it("API: a close request needs an Admin", async () => {
    const r = await call(closePost, `/api/v1/financial-years/${curId}/close-requests`, accountant, { method: "POST", body: { reason: "x" }, params: { id: curId }, idempotencyKey: "close-acc-0001" });
    expect(r.status).toBe(403);
  });
});
