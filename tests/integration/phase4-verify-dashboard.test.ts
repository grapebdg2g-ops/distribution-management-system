/**
 * Phase 4 Step 10 (plan §M9): the new db:verify checks and the accounting dashboard widgets.
 *
 * The verify tests write broken data the way only a direct database edit could (user triggers switched
 * off for that one transaction), then expect the matching check to fail and to name the record.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { postJournal } from "@/server/posting/journal";
import { runChecks } from "../../scripts/verify-ledgers";
import { getDashboard, type DashboardData } from "@/server/modules/dashboard/queries";
import { recordExpenseIncome } from "@/server/modules/accounting/expenses";
import { createVoucher, postVoucher } from "@/server/modules/accounting/vouchers";
import { closeCheck, lockPeriod } from "@/server/modules/accounting/period";
import { profitLoss } from "@/server/modules/accounting/statements";
import * as dashboardRoute from "@/app/api/v1/dashboard/route";
import { call } from "../http";
import { freshDb, fundAccount, makeProduct, meta, superAdmin, userWithCustomRole, userWithRole } from "../helpers";
import { monthStartISO, todayISO } from "@/lib/dates";

const url = process.env.DATABASE_URL!;
const TODAY = todayISO();

/** Run SQL with the user triggers of the given tables switched off, as a direct database edit would. */
async function tamper(tables: string[], statements: string[]) {
  await ownerDb.$transaction(async (tx) => {
    for (const t of tables) await tx.$executeRawUnsafe(`ALTER TABLE "${t}" DISABLE TRIGGER USER`);
    for (const s of statements) await tx.$executeRawUnsafe(s);
    for (const t of tables) await tx.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER USER`);
  });
}

async function failures() {
  const results = await runChecks(url);
  return new Map(results.filter((r) => !r.ok).map((r) => [r.name, r.problems.join(" | ")]));
}

const CHECK = {
  arap: "AR control equals the sum of customer balances; AP control equals the sum of supplier balances",
  inventory: "Inventory control account equals Σ quantity × weighted average cost (within rounding)",
  docs: "Every posted or reversed voucher, expense and income has exactly one matching journal entry",
  lock: "Nothing dated on or before a lock date was recorded after that lock was set",
  closed: "Closed financial years: income and expense accounts net to zero, Drawings is cleared, the close was approved",
  unlock: "Every applied period unlock was approved by two different Admins, once",
  nonJv: "Receivables and payables are moved only by journal vouchers, never by receipt, payment or contra vouchers",
  restricted: "Vouchers, expenses and income never post to SR Receivable, Commission Payable or Inventory",
  jv: "Every journal voucher above the approval limit, or using Opening Balance Equity (3900), has an approved request",
  opening: "Customer and supplier opening-balance figures equal their opening-balance ledger lines",
};

/** Raw rows for a hand-made journal entry with two lines. */
function rawEntry(o: { id: string; no: string; date: string; fy: string; user: string; source: string; sourceId?: string; amount: string; dr: string; cr: string; drParty?: string }) {
  return [
    `INSERT INTO "journal_entries" ("id","entryNo","date","financialYearId","source","sourceId","narration","totalDebit","totalCredit","status","createdById","createdAt")
       VALUES ('${o.id}','${o.no}','${o.date}','${o.fy}','${o.source}',${o.sourceId ? `'${o.sourceId}'` : "NULL"},'tampered',${o.amount},${o.amount},'POSTED','${o.user}',clock_timestamp())`,
    `INSERT INTO "journal_entry_lines" ("id","journalEntryId","lineNo","accountId","debit","credit","date","customerId")
       VALUES ('${o.id}-1','${o.id}',1,'${o.dr}',${o.amount},0,'${o.date}',${o.drParty ? `'${o.drParty}'` : "NULL"}),
              ('${o.id}-2','${o.id}',2,'${o.cr}',0,${o.amount},'${o.date}',NULL)`,
  ];
}

describe("db:verify Phase 4 checks catch direct database edits", () => {
  let user: string, fy: string;
  const acc: Record<string, string> = {};

  beforeEach(async () => {
    await freshDb();
    user = (await superAdmin()).user.id;
    fy = (await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } })).id;
    for (const k of ["CASH", "AR", "AP", "INVENTORY", "OPENING_EQUITY", "OTHER_INCOME", "DRAWINGS", "SR_RECEIVABLE"]) {
      acc[k] = (await prisma.chartOfAccount.findFirstOrThrow({ where: { systemKey: k } })).id;
    }
    acc.expense = (await prisma.expenseCategory.findFirstOrThrow({ orderBy: { name: "asc" } })).coaId;
  });

  it("all checks pass on a fresh database", async () => {
    expect([...(await failures()).keys()]).toEqual([]);
  });

  it("AR control ≠ customer sub-ledgers", async () => {
    const c = await prisma.customer.create({ data: { code: "T1", name: "Tamper Store", mobile: "01700000001", type: "RETAIL", defaultTier: "RETAIL" } });
    await withTx((tx) => postJournal(tx, { date: "2026-12-01", source: "OPENING_BALANCE", narration: "due", userId: user,
      lines: [{ account: { key: "AR" }, debit: "300", customerId: c.id }, { account: { key: "OPENING_EQUITY" }, credit: "300" }] }));
    await tamper(["journal_entry_lines"], [`UPDATE "journal_entry_lines" SET "customerId" = NULL WHERE "customerId" = '${c.id}'`]);
    const f = await failures();
    expect(f.get(CHECK.arap)).toMatch(/AR control account 300\.00 ≠ Σ customer sub-ledgers 0/);
  });

  it("Inventory control ≠ Σ qty × WAC", async () => {
    const p = await makeProduct({ name: "Tamper Bulb" });
    const wh = await prisma.warehouse.findFirstOrThrow({ where: { isDefault: true } });
    await tamper(["inventory"], [`INSERT INTO "inventory" ("warehouseId","productId","qtyOnHand","avgCost","updatedAt") VALUES ('${wh.id}','${p.id}',10,25,now())`]);
    expect((await failures()).get(CHECK.inventory)).toMatch(/Inventory account 0 vs Σ qty × WAC 250\.00/);
  });

  it("a posted expense whose journal is missing, or a journal with no document", async () => {
    await fundAccount((await prisma.moneyAccount.findFirstOrThrow()).id, "5000", "2026-12-01");
    const admin = (await superAdmin()).auth;
    const cat = await prisma.expenseCategory.findFirstOrThrow({ orderBy: { name: "asc" } });
    const cash = await prisma.moneyAccount.findFirstOrThrow();
    const ex = await recordExpenseIncome(admin, "EXPENSE", { date: "2026-12-02", categoryId: cat.id, moneyAccountId: cash.id, amount: "120" }, meta);
    await tamper(["expenses"], [`UPDATE "expenses" SET "amount" = 99 WHERE "id" = '${ex.id}'`]);
    await tamper(["journal_entries", "journal_entry_lines"], rawEntry({ id: "orph", no: "ORPH-1", date: "2026-12-02", fy, user, source: "VOUCHER", sourceId: "nothing", amount: "10", dr: acc.CASH, cr: acc.OTHER_INCOME }));
    const p = (await failures()).get(CHECK.docs)!;
    expect(p).toMatch(/Expense EX-\S+ \(posted\): journal \S+ is for 120\.00, the document for 99\.00/);
    expect(p).toMatch(/Voucher ORPH-1 \(posted\): journal entry with no voucher document/);
  });

  it("an entry written into a locked period after the lock", async () => {
    const accountant = await userWithRole("ACCOUNTANT");
    await lockPeriod(accountant.auth, fy, { lockedThrough: "2026-11-30" }, meta);
    expect((await failures()).has(CHECK.lock)).toBe(false);
    await tamper(["journal_entries", "journal_entry_lines"], rawEntry({ id: "late", no: "LATE-1", date: "2026-11-15", fy, user, source: "OPENING_BALANCE", amount: "75", dr: acc.CASH, cr: acc.OPENING_EQUITY }));
    expect((await failures()).get(CHECK.lock)).toMatch(/FY 2026-27 is locked through 30-11-2026, but journal entry LATE-1 dated 15-11-2026 was recorded at .*, after the lock/);
  });

  it("a financial year marked closed by hand", async () => {
    await withTx((tx) => postJournal(tx, { date: "2026-08-01", source: "OPENING_BALANCE", narration: "x", userId: user,
      lines: [{ account: { key: "CASH" }, debit: "40" }, { account: { key: "OTHER_INCOME" }, credit: "40" }] }));
    await tamper(["financial_years"], [`UPDATE "financial_years" SET "isClosed" = true, "closedAt" = now() WHERE "id" = '${fy}'`]);
    const p = (await failures()).get(CHECK.closed)!;
    expect(p).toMatch(/4900 Other Income — balance -40\.00, expected 0/);
    expect(p).toMatch(/year-end close — not locked through the year end/);
  });

  it("an unlock record without a two-Admin approval", async () => {
    await tamper(["approval_requests", "financial_year_unlocks"], [
      `INSERT INTO "approval_requests" ("id","type","entity","entityId","reason","status","requestedById","createdAt") VALUES ('ap-x','PERIOD_UNLOCK','FinancialYear','${fy}','r','PENDING','${user}',now())`,
      `INSERT INTO "financial_year_unlocks" ("approvalId","financialYearId","fromDate","toDate","appliedAt") VALUES ('ap-x','${fy}','2026-11-30',NULL,now())`,
    ]);
    expect((await failures()).get(CHECK.unlock)).toMatch(/FY 2026-27: unlock ap-x has no valid two-Admin approval record/);
  });

  it("a receipt voucher on AR, an expense on Inventory, and a large journal voucher without approval", async () => {
    const c = await prisma.customer.create({ data: { code: "T2", name: "Tamper Two", mobile: "01700000002", type: "RETAIL", defaultTier: "RETAIL" } });
    await tamper(["journal_entries", "journal_entry_lines", "transactions"], [
      ...rawEntry({ id: "rv", no: "JE-RV", date: "2026-12-03", fy, user, source: "VOUCHER", sourceId: "v-rv", amount: "500", dr: acc.CASH, cr: acc.AR }),
      `UPDATE "journal_entry_lines" SET "customerId" = '${c.id}' WHERE "id" = 'rv-2'`,
      `INSERT INTO "transactions" ("id","voucherNo","type","date","narration","amount","status","journalEntryId","createdById","createdAt","updatedAt")
         VALUES ('v-rv','RV-T-1','RECEIPT','2026-12-03','t',500,'POSTED','rv','${user}',now(),now())`,
      ...rawEntry({ id: "jv", no: "JE-JV", date: "2026-12-03", fy, user, source: "VOUCHER", sourceId: "v-jv", amount: "60000", dr: acc.DRAWINGS, cr: acc.CASH }),
      `INSERT INTO "transactions" ("id","voucherNo","type","date","narration","amount","status","journalEntryId","createdById","createdAt","updatedAt")
         VALUES ('v-jv','JV-T-1','JOURNAL','2026-12-03','t',60000,'POSTED','jv','${user}',now(),now())`,
      ...rawEntry({ id: "ex", no: "JE-EX", date: "2026-12-03", fy, user, source: "EXPENSE", amount: "80", dr: acc.INVENTORY, cr: acc.CASH }),
    ]);
    const f = await failures();
    expect(f.get(CHECK.nonJv)).toMatch(/RV-T-1 \(receipt voucher\) posts to AR/);
    expect(f.get(CHECK.restricted)).toMatch(/JE-EX \(expense\) posts to 1300 Inventory/);
    expect(f.get(CHECK.jv)).toMatch(/JV-T-1 for 60000\.00 is above the limit 50000: no approval request/);
  });

  it("the approval limit is judged as it stood when the voucher was posted", async () => {
    // A ৳30,000 JV posted while the limit was 50,000 stays valid after the owner lowers it to 20,000.
    await tamper(["journal_entries", "journal_entry_lines", "transactions"], [
      ...rawEntry({ id: "jv2", no: "JE-JV2", date: "2026-12-03", fy, user, source: "VOUCHER", sourceId: "v-jv2", amount: "30000", dr: acc.DRAWINGS, cr: acc.CASH }),
      `INSERT INTO "transactions" ("id","voucherNo","type","date","narration","amount","status","journalEntryId","createdById","createdAt","updatedAt")
         VALUES ('v-jv2','JV-T-2','JOURNAL','2026-12-03','t',30000,'POSTED','jv2','${user}',now(),now())`,
    ]);
    expect((await failures()).has(CHECK.jv)).toBe(false);
    // The settings change is audited by the application; the database stamps its time (migration 20261219001100).
    await withTx((tx) => tx.auditLog.create({ data: { userId: user, action: "UPDATE_SETTINGS", entity: "SystemSetting",
      before: { "posting.journalApprovalThreshold": "50000" }, after: { "posting.journalApprovalThreshold": "20000" } } }));
    await prisma.systemSetting.upsert({ where: { key: "posting.journalApprovalThreshold" }, update: { value: "20000" }, create: { key: "posting.journalApprovalThreshold", value: "20000", group: "BUSINESS" } });
    expect((await failures()).has(CHECK.jv)).toBe(false);
  });

  it("a customer's opening balance typed in by hand", async () => {
    const c = await prisma.customer.create({ data: { code: "T3", name: "Tamper Three", mobile: "01700000003", type: "RETAIL", defaultTier: "RETAIL" } });
    await tamper(["customers"], [`UPDATE "customers" SET "openingBalance" = 900, "openingBalanceDate" = '2026-07-01' WHERE "id" = '${c.id}'`]);
    expect((await failures()).get(CHECK.opening)).toMatch(/customer T3: opening balance shown 900\.00, opening-balance ledger 0/);
    // The year-end close check names the failing record too.
    const ledger = (await closeCheck(prisma, fy)).checks.find((c) => c.key === "ledger")!;
    expect(ledger.ok).toBe(false);
    expect(ledger.detail).toMatch(/opening-balance ledger lines — customer T3: opening balance shown 900\.00/);
  });

  it("the database stamps journal and lock times with its own clock", async () => {
    const e = await withTx((tx) => postJournal(tx, { date: "2026-12-01", source: "OPENING_BALANCE", narration: "t", userId: user,
      lines: [{ account: { key: "CASH" }, debit: "1" }, { account: { key: "OPENING_EQUITY" }, credit: "1" }] }));
    const [{ db }] = await prisma.$queryRaw<{ db: Date }[]>`SELECT clock_timestamp() db`;
    expect(Math.abs(e.createdAt.getTime() - db.getTime())).toBeLessThan(5000);
    await expect(prisma.financialYear.update({ where: { id: fy }, data: { lockedAt: new Date("2020-01-01") } })).rejects.toThrow(/DMS_FY_PROTECTED: the lock time is set by the database/);
  });
});

type Full = { [K in keyof DashboardData]: NonNullable<DashboardData[K]> };

describe("dashboard: accounting widgets and permission-gated data", () => {
  type Who = Awaited<ReturnType<typeof userWithRole>>;
  let admin: Who, accountant: Who, accountant2: Who, viewOnly: Who, salesOnly: Who, manager: Who;
  let expenseId: string;

  beforeAll(async () => {
    await freshDb();
    admin = await superAdmin() as unknown as Who;
    accountant = await userWithRole("ACCOUNTANT");
    accountant2 = await userWithRole("ACCOUNTANT");
    manager = await userWithRole("MANAGER");
    viewOnly = await userWithCustomRole("DASH_ONLY", [["dashboard", "VIEW"]]);
    salesOnly = await userWithCustomRole("DASH_SALES", [["dashboard", "VIEW"], ["sales", "VIEW"]]);
    const cash = await prisma.moneyAccount.findFirstOrThrow();
    await fundAccount(cash.id, "100000", monthStartISO(TODAY));
    const cat = await prisma.expenseCategory.findFirstOrThrow({ orderBy: { name: "asc" } });
    const incomeCat = await prisma.incomeCategory.findFirstOrThrow({ orderBy: { name: "asc" } });
    expenseId = (await recordExpenseIncome(accountant.auth, "EXPENSE", { date: TODAY, categoryId: cat.id, moneyAccountId: cash.id, amount: "1500" }, meta)).id;
    await recordExpenseIncome(accountant.auth, "EXPENSE", { date: TODAY, categoryId: cat.id, moneyAccountId: cash.id, amount: "250.50" }, meta);
    await recordExpenseIncome(accountant.auth, "INCOME", { date: TODAY, categoryId: incomeCat.id, moneyAccountId: cash.id, amount: "4000" }, meta);
    // A journal voucher using Opening Balance Equity always waits for a second person (C1).
    const drawings = await prisma.chartOfAccount.findFirstOrThrow({ where: { systemKey: "DRAWINGS" } });
    const obe = await prisma.chartOfAccount.findFirstOrThrow({ where: { systemKey: "OPENING_EQUITY" } });
    const jv = await createVoucher(accountant.auth, { type: "JOURNAL", date: TODAY, narration: "Owner drawing found in opening review", lines: [
      { accountId: drawings.id, debit: "700", credit: "0" }, { accountId: obe.id, debit: "0", credit: "700" }] }, meta);
    expect((await postVoucher(accountant.auth, jv.id, {}, meta)).status).toBe("PENDING_APPROVAL");
  });

  it("shows today's posted expenses from their journal entries", async () => {
    const d = (await getDashboard(accountant.auth)) as Full;
    expect(d.expensesToday).toEqual({ total: "1750.50", count: 2 });
    expect(expenseId).toBeTruthy();
  });

  it("shows month-to-date profit and loss equal to the P&L statement", async () => {
    const d = (await getDashboard(accountant.auth)) as Full;
    const pl = await profitLoss(monthStartISO(TODAY), TODAY);
    expect(d.profitMonthToDate).toMatchObject({ from: monthStartISO(TODAY), to: TODAY, netProfit: pl.netProfit, grossProfit: pl.grossProfit });
    expect(d.profitMonthToDate.netProfit).toBe("2249.50"); // 4,000 income − 1,750.50 expenses
    expect(d.profitMonthToDate.otherIncome).toBe("4000.00");
    expect(d.profitMonthToDate.expenses).toBe("1750.50");
  });

  it("counts pending accounting approvals, and which the user may decide", async () => {
    const mine = (await getDashboard(accountant.auth)) as Full;
    expect(mine.pendingApprovals).toMatchObject({ total: 1, forYou: 0, yours: 1, byType: [{ type: "JOURNAL_VOUCHER", count: 1 }] });
    const other = (await getDashboard(accountant2.auth)) as Full;
    expect(other.pendingApprovals).toMatchObject({ total: 1, forYou: 1, yours: 0 });
    const mgr = await getDashboard(manager.auth);
    if (mgr.pendingApprovals) expect(mgr.pendingApprovals.forYou).toBe(0); // no accounting approve permission
  });

  it("computes only the sections the role may see, in the API as well", async () => {
    const none = await getDashboard(viewOnly.auth);
    for (const k of ["salesToday", "cashToday", "overall", "dailySales", "monthlySales", "progress", "accountBalances", "recentTransactions",
      "recentSales", "topProducts", "topRetailers", "lowStock", "expensesToday", "profitMonthToDate", "pendingApprovals"] as const) {
      expect(none[k], k).toBeNull();
    }
    expect(none.profile).toEqual({ retailers: null, suppliers: null, staff: null });

    const sales = await getDashboard(salesOnly.auth);
    expect(sales.salesToday).not.toBeNull();
    expect(sales.cashToday).toBeNull();
    expect(sales.profitMonthToDate).toBeNull();
    expect(sales.pendingApprovals).toBeNull();

    const api = await call(dashboardRoute.GET, "/api/v1/dashboard", salesOnly);
    expect(api.status).toBe(200);
    const body = api.json.data as DashboardData;
    expect(body.salesToday).not.toBeNull();
    expect(body.cashToday).toBeNull();
    expect(body.accountBalances).toBeNull();
    expect(body.expensesToday).toBeNull();
    expect(api.text).not.toContain("1750.50");

    const full = await call(dashboardRoute.GET, "/api/v1/dashboard", accountant);
    expect((full.json.data as Full).expensesToday.total).toBe("1750.50");

    const noDash = await userWithCustomRole("NO_DASH", [["sales", "VIEW"]]);
    expect((await call(dashboardRoute.GET, "/api/v1/dashboard", noDash)).status).toBe(403);
  });

  it("only reads: loading the dashboard changes no journal, balance or document", async () => {
    const snap = async () => prisma.$queryRaw<unknown[]>`
      SELECT (SELECT count(*) FROM "journal_entries")::int je, (SELECT count(*) FROM "journal_entry_lines")::int jl,
             (SELECT COALESCE(SUM("debit"), 0)::text FROM "journal_entry_lines") dr, (SELECT COALESCE(SUM("credit"), 0)::text FROM "journal_entry_lines") cr,
             (SELECT count(*) FROM "approval_requests")::int ar, (SELECT count(*) FROM "expenses")::int ex,
             (SELECT md5(string_agg("id" || "status"::text, ',' ORDER BY "id")) FROM "journal_entries") st`;
    const before = await snap();
    await getDashboard(admin.auth);
    await getDashboard(accountant.auth);
    await call(dashboardRoute.GET, "/api/v1/dashboard", accountant);
    expect(await snap()).toEqual(before);
    // The route has no write method at all.
    expect(Object.keys(dashboardRoute).sort()).toEqual(["GET"]);
  });
});
