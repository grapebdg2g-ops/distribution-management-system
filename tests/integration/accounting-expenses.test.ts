/**
 * Phase 4 step 4 (M4; D5, D11) and the reversal rules for these documents (M5; D7, D8).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { runChecks } from "../../scripts/verify-ledgers";
import { prisma } from "@/server/db";
import { ownerDb } from "../owner-db";
import { recordExpenseIncome, saveCategory, getExpenseIncome, listExpenseIncome } from "@/server/modules/accounting/expenses";
import { reverseDocument } from "@/server/modules/accounting/reversals";
import { decide } from "@/server/modules/approvals/decide";
import { accountBalance } from "@/server/posting/ledger";
import { POST as expensePost } from "@/app/api/v1/expenses/route";
import { POST as reversePost } from "@/app/api/v1/expenses/[id]/reverse/route";
import { call } from "../http";
import { freshDb, fundAccount, meta, superAdmin, userWithCustomRole, userWithRole } from "../helpers";
import { todayISO } from "@/lib/dates";

type Who = Awaited<ReturnType<typeof userWithRole>>;
let accountant: Who, accountant2: Who;
let cashId: string, cashCoa: string;
let officeCat: string, otherIncomeCat: string;

const cashBalance = async () => (await accountBalance(prisma, cashCoa)).toFixed(2);

beforeAll(async () => {
  await freshDb();
  await superAdmin();
  accountant = await userWithRole("ACCOUNTANT");
  accountant2 = await userWithRole("ACCOUNTANT");
  const cash = await prisma.moneyAccount.findFirstOrThrow({ where: { coa: { systemKey: "CASH" } } });
  cashId = cash.id; cashCoa = cash.coaId;
  await fundAccount(cashId, "200000", "2026-07-01");
  officeCat = (await prisma.expenseCategory.findFirstOrThrow({ orderBy: { name: "asc" } })).id;
  otherIncomeCat = (await prisma.incomeCategory.findFirstOrThrow({ orderBy: { name: "asc" } })).id;
});

describe("expenses and income", () => {
  it("posts an expense when saved: EX- number, Dr category account / Cr cash", async () => {
    const r = await recordExpenseIncome(accountant.auth, "EXPENSE", { date: "2026-12-01", categoryId: officeCat, moneyAccountId: cashId, amount: "1250.50", reference: "BILL-1", description: "Stationery" }, meta);
    expect(r.no).toMatch(/^EX-\d{4}-0{5}1$/);
    const d = await getExpenseIncome("EXPENSE", r.id);
    expect(d).toMatchObject({ status: "POSTED", amount: "1250.50", reference: "BILL-1" });
    const lines = await prisma.journalLine.findMany({ where: { journalEntryId: d.journalEntryId }, orderBy: { lineNo: "asc" } });
    expect(lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([[d.category.coaId, "1250.50", "0.00"], [cashCoa, "0.00", "1250.50"]]);
    expect(await cashBalance()).toBe("198749.50");
  });

  it("posts other income: IN- number, Dr cash / Cr income account", async () => {
    const r = await recordExpenseIncome(accountant.auth, "INCOME", { date: "2026-12-02", categoryId: otherIncomeCat, moneyAccountId: cashId, amount: "500" }, meta);
    expect(r.no).toMatch(/^IN-\d{4}-0{5}1$/);
    expect(await cashBalance()).toBe("199249.50");
    const list = await listExpenseIncome("INCOME", { page: 1, pageSize: 25, dir: "desc" });
    expect(list.postedTotal).toBe("500.00");
  });

  it("follows the overdraw policy and refuses future dates", async () => {
    await expect(recordExpenseIncome(accountant.auth, "EXPENSE", { date: "2026-12-01", categoryId: officeCat, moneyAccountId: cashId, amount: "999999" }, meta)).rejects.toThrow(/Not enough money/);
    await expect(recordExpenseIncome(accountant.auth, "EXPENSE", { date: "2099-01-01", categoryId: officeCat, moneyAccountId: cashId, amount: "1" }, meta)).rejects.toThrow(/future/);
  });

  it("needs accounting CREATE and POST (D5, D6)", async () => {
    const manager = await userWithRole("MANAGER");
    const body = { date: "2026-12-01", categoryId: officeCat, moneyAccountId: cashId, amount: "10" };
    expect((await call(expensePost, "/api/v1/expenses", manager, { method: "POST", body, idempotencyKey: "exp-mgr-0001" })).status).toBe(403);
    const createOnly = await userWithCustomRole("EXP_CREATE_ONLY", [["accounting", "VIEW"], ["accounting", "CREATE"]]);
    const co = await call(expensePost, "/api/v1/expenses", createOnly, { method: "POST", body, idempotencyKey: "exp-co-0001" });
    expect(co.status, co.text).toBe(403);
    expect((await call(expensePost, "/api/v1/expenses", accountant, { method: "POST", body, idempotencyKey: "exp-acc-0001" })).status).toBe(200);
  });

  it("keeps categories on usable accounts (service and database)", async () => {
    const cogs = await prisma.chartOfAccount.findUniqueOrThrow({ where: { systemKey: "COGS" } });
    await expect(saveCategory(accountant.auth, "EXPENSE", null, { name: "Bad", coaId: cogs.id }, meta)).rejects.toThrow(/Select an active expense account/);
    await expect(prisma.expenseCategory.create({ data: { name: "Bad raw", coaId: cogs.id } })).rejects.toThrow(/DMS_CATEGORY_INVALID/);
    const income = await prisma.chartOfAccount.findFirstOrThrow({ where: { type: "INCOME", isGroup: false, systemKey: "OTHER_INCOME" } });
    await expect(saveCategory(accountant.auth, "EXPENSE", null, { name: "Wrong type", coaId: income.id }, meta)).rejects.toThrow(/expense account/);
    const c = await saveCategory(accountant.auth, "EXPENSE", null, { name: "Generator", coaId: (await prisma.expenseCategory.findUniqueOrThrow({ where: { id: officeCat } })).coaId }, meta);
    await saveCategory(accountant.auth, "EXPENSE", c.id, { name: "Generator", coaId: c.coaId, isActive: false }, meta);
    await expect(recordExpenseIncome(accountant.auth, "EXPENSE", { date: "2026-12-01", categoryId: c.id, moneyAccountId: cashId, amount: "10" }, meta)).rejects.toThrow(/active category/);
  });

  it("cannot be edited or deleted in the database", async () => {
    const e = await prisma.expense.findFirstOrThrow();
    await expect(prisma.expense.update({ where: { id: e.id }, data: { amount: "1" } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ownerDb.expense.delete({ where: { id: e.id } })).rejects.toThrow(/DMS_IMMUTABLE/);
  });
});

describe("reversal (D7, D8)", () => {
  it("reverses at or below the threshold at once, with a reason, on the original date", async () => {
    const r = await recordExpenseIncome(accountant.auth, "EXPENSE", { date: "2026-12-03", categoryId: officeCat, moneyAccountId: cashId, amount: "50000" }, meta);
    const before = await cashBalance();
    await expect(reverseDocument(accountant.auth, "Expense", r.id, { reason: "" }, meta)).rejects.toThrow(/Reason/);
    const out = await reverseDocument(accountant.auth, "Expense", r.id, { reason: "Entered twice" }, meta);
    expect(out).toMatchObject({ status: "REVERSED", date: "2026-12-03" });
    expect(Number(await cashBalance())).toBe(Number(before) + 50000);
    const d = await getExpenseIncome("EXPENSE", r.id);
    expect(d).toMatchObject({ status: "REVERSED", reversalReason: "Entered twice", reversedById: accountant.user.id });
    await expect(reverseDocument(accountant.auth, "Expense", r.id, { reason: "again" }, meta)).rejects.toThrow(/already reversed/);
  });

  it("only accounting approvers reverse", async () => {
    const r = await recordExpenseIncome(accountant.auth, "EXPENSE", { date: "2026-12-03", categoryId: officeCat, moneyAccountId: cashId, amount: "10" }, meta);
    const noApprove = await userWithCustomRole("EXP_NO_APPROVE", [["accounting", "VIEW"], ["accounting", "CREATE"], ["accounting", "POST"]]);
    expect((await call(reversePost, `/api/v1/expenses/${r.id}/reverse`, noApprove, { method: "POST", body: { reason: "x" }, params: { id: r.id }, idempotencyKey: "exp-rev-0001" })).status).toBe(403);
  });

  it("above the threshold asks for approval; another approver decides and it posts in the same step", async () => {
    const r = await recordExpenseIncome(accountant.auth, "INCOME", { date: "2026-12-04", categoryId: otherIncomeCat, moneyAccountId: cashId, amount: "50000.01" }, meta);
    const out = await reverseDocument(accountant.auth, "Income", r.id, { reason: "Wrong category" }, meta);
    expect(out.status).toBe("PENDING_APPROVAL");
    if (out.status !== "PENDING_APPROVAL") return;
    await expect(reverseDocument(accountant.auth, "Income", r.id, { reason: "again" }, meta)).rejects.toThrow(/already waiting/);
    await expect(decide(accountant.auth, out.approvalId, "APPROVED", null, meta)).rejects.toThrow(/your own request/);
    const manager = await userWithRole("MANAGER"); // approvals:APPROVE but no accounting:APPROVE
    await expect(decide(manager.auth, out.approvalId, "APPROVED", null, meta)).rejects.toThrow();
    await decide(accountant2.auth, out.approvalId, "APPROVED", "ok", meta);
    const d = await getExpenseIncome("INCOME", r.id);
    expect(d).toMatchObject({ status: "REVERSED", reversalApprovalId: out.approvalId, reversedById: accountant2.user.id, reversalReason: "Wrong category" });
    const rev = await prisma.journalEntry.findUniqueOrThrow({ where: { id: d.reversalEntryId! } });
    expect(rev.approvalRequestId).toBe(out.approvalId);
  });

  it("a rejected request leaves the document posted", async () => {
    const r = await recordExpenseIncome(accountant.auth, "EXPENSE", { date: "2026-12-04", categoryId: officeCat, moneyAccountId: cashId, amount: "60000" }, meta);
    const out = await reverseDocument(accountant.auth, "Expense", r.id, { reason: "Check" }, meta);
    if (out.status !== "PENDING_APPROVAL") throw new Error("expected approval");
    await expect(decide(accountant2.auth, out.approvalId, "REJECTED", null, meta)).rejects.toThrow(/reason/);
    await decide(accountant2.auth, out.approvalId, "REJECTED", "It is correct", meta);
    expect((await getExpenseIncome("EXPENSE", r.id)).status).toBe("POSTED");
  });

  it("an income reversal that would overdraw cash is refused", async () => {
    const bank = await prisma.moneyAccount.create({ data: { name: "Empty Wallet", kind: "MOBILE_BANKING", coaId: (await prisma.chartOfAccount.create({ data: { code: "1139", name: "Empty Wallet", type: "ASSET", normalBalance: "DEBIT", parentId: (await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "1130" } })).id } })).id } });
    const r = await recordExpenseIncome(accountant.auth, "INCOME", { date: "2026-12-05", categoryId: otherIncomeCat, moneyAccountId: bank.id, amount: "100" }, meta);
    await recordExpenseIncome(accountant.auth, "EXPENSE", { date: "2026-12-05", categoryId: officeCat, moneyAccountId: bank.id, amount: "100" }, meta);
    await expect(reverseDocument(accountant.auth, "Income", r.id, { reason: "x" }, meta)).rejects.toThrow(/Not enough money in Empty Wallet/);
  });

  it("dates the reversal today when the original date is locked (D8)", async () => {
    const r = await recordExpenseIncome(accountant.auth, "EXPENSE", { date: "2026-12-06", categoryId: officeCat, moneyAccountId: cashId, amount: "100" }, meta);
    const fy = await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } });
    await prisma.financialYear.update({ where: { id: fy.id }, data: { lockedThrough: new Date("2026-12-06T00:00:00Z"), lockedAt: new Date(), lockedById: accountant.user.id } });
    const out = await reverseDocument(accountant.auth, "Expense", r.id, { reason: "late" }, meta);
    expect(out).toMatchObject({ status: "REVERSED", date: todayISO() });
    await expect(recordExpenseIncome(accountant.auth, "EXPENSE", { date: "2026-12-06", categoryId: officeCat, moneyAccountId: cashId, amount: "1" }, meta)).rejects.toThrow(/locked through 06-12-2026/);
  });
});

describe("db:verify on these books (Step 10)", () => {
  it("passes every integrity check, Phase 4 checks included", async () => {
    const results = await runChecks(process.env.DATABASE_URL!);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });
});
