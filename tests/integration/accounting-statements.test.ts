/**
 * Phase 4 step 7 (M8; D16, D17, M1): statements are worked out from journal lines only.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { runChecks } from "../../scripts/verify-ledgers";
import { prisma } from "@/server/db";
import { recordExpenseIncome } from "@/server/modules/accounting/expenses";
import { createVoucher, postVoucher } from "@/server/modules/accounting/vouchers";
import { reverseDocument } from "@/server/modules/accounting/reversals";
import { balanceSheet, cashFlow, generalLedger, profitLoss, trialBalance, cashPosition, assertRange } from "@/server/modules/accounting/statements";
import { GET as reportGet } from "@/app/api/v1/accounting/reports/[report]/route";
import { call } from "../http";
import { freshDb, fundAccount, meta, superAdmin, userWithCustomRole, userWithRole } from "../helpers";

type Who = Awaited<ReturnType<typeof userWithRole>>;
let acct: Who;
const id: Record<string, string> = {};

const voucher = async (type: string, date: string, narration: string, lines: { accountId: string; debit?: string; credit?: string }[]) => {
  const d = await createVoucher(acct.auth, { type, date, narration, lines: lines.map((l) => ({ debit: "0", credit: "0", ...l })) }, meta);
  await postVoucher(acct.auth, d.id, {}, meta);
  return d.id;
};

beforeAll(async () => {
  await freshDb();
  await superAdmin();
  acct = await userWithRole("ACCOUNTANT");
  for (const [k, code] of Object.entries({ cash: "1110", capital: "3100", furniture: "1610", office: "6700", other: "4900", loans: "2500", advances: "1500" })) {
    id[k] = (await prisma.chartOfAccount.findUniqueOrThrow({ where: { code } })).id;
  }
  const bankCoa = await prisma.chartOfAccount.create({ data: { code: "1121", name: "Test Bank", type: "ASSET", normalBalance: "DEBIT", parentId: (await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "1120" } })).id } });
  await prisma.moneyAccount.create({ data: { name: "Test Bank", kind: "BANK", coaId: bankCoa.id, bankName: "Test" } });
  id.bank = bankCoa.id;
  const cash = await prisma.moneyAccount.findFirstOrThrow({ where: { coaId: id.cash } });
  id.cashMoney = cash.id;
  const cat = await prisma.expenseCategory.findFirstOrThrow({ where: { coaId: id.office } });
  const inc = await prisma.incomeCategory.findFirstOrThrow({ where: { coaId: id.other } });

  await fundAccount(cash.id, "100000", "2026-07-01");                                       // opening: Dr cash / Cr 3900
  await recordExpenseIncome(acct.auth, "EXPENSE", { date: "2026-12-02", categoryId: cat.id, moneyAccountId: cash.id, amount: "1000" }, meta);
  await recordExpenseIncome(acct.auth, "INCOME", { date: "2026-12-03", categoryId: inc.id, moneyAccountId: cash.id, amount: "500" }, meta);
  await voucher("RECEIPT", "2026-12-04", "Capital brought in", [{ accountId: id.cash, debit: "20000" }, { accountId: id.capital, credit: "20000" }]);
  await voucher("PAYMENT", "2026-12-05", "=Office desk", [{ accountId: id.furniture, debit: "5000" }, { accountId: id.cash, credit: "5000" }]);
  await voucher("CONTRA", "2026-12-06", "Cash deposited", [{ accountId: id.bank, debit: "30000" }, { accountId: id.cash, credit: "30000" }]);
  await voucher("RECEIPT", "2026-12-07", "Loan received", [{ accountId: id.bank, debit: "10000" }, { accountId: id.loans, credit: "10000" }]);
  await voucher("PAYMENT", "2026-12-08", "Advance to landlord", [{ accountId: id.advances, debit: "2000" }, { accountId: id.cash, credit: "2000" }]);
  // A reversed receipt nets to nothing in every statement.
  const wrong = await voucher("RECEIPT", "2026-12-09", "Wrong receipt", [{ accountId: id.cash, debit: "700" }, { accountId: id.other, credit: "700" }]);
  await reverseDocument(acct.auth, "Voucher", wrong, { reason: "Wrong" }, meta);
});

describe("statements from the journal", () => {
  it("trial balance balances and includes every posted account", async () => {
    const tb = await trialBalance("2026-12-15");
    expect(tb.balanced).toBe(true);
    const cash = tb.lines.find((l) => l.code === "1110")!;
    expect(cash.debit).toBe("82500.00"); // 100000 − 1000 + 500 + 20000 − 5000 − 30000 − 2000 (+700 − 700)
    expect(tb.lines.find((l) => l.code === "3900")!.credit).toBe("100000.00");
  });

  it("profit & loss: income less expenses for the period", async () => {
    const pl = await profitLoss("2026-12-01", "2026-12-31");
    expect(pl.sections.find((s) => s.key === "otherIncome")!.total).toBe("500.00");
    expect(pl.sections.find((s) => s.key === "expenses")!.total).toBe("1000.00");
    expect(pl.netProfit).toBe("-500.00");
    expect((await profitLoss("2026-07-01", "2026-11-30")).netProfit).toBe("0.00");
  });

  it("balance sheet balances, with the year's result shown as profit not yet closed", async () => {
    const bs = await balanceSheet("2026-12-15");
    expect(bs.balanced).toBe(true);
    expect(bs.assets.total).toBe("129500.00"); // cash 82500 + bank 40000 + furniture 5000 + advance 2000
    expect(bs.equity.profitNotClosed).toBe("-500.00");
    expect(bs.totalLiabilitiesAndEquity).toBe("129500.00");
  });

  it("cash flow classifies by D16, leaves transfers out and reconciles to the closing balance", async () => {
    const cf = await cashFlow("2026-12-01", "2026-12-31");
    expect(cf.opening).toBe("100000.00");
    expect(cf.closing).toBe("122500.00");
    expect(cf.reconciles).toBe(true);
    expect(cf.operating.total).toBe("-500.00");
    expect(cf.investing).toMatchObject({ total: "-5000.00", items: [{ label: "1610 Furniture & Equipment", amount: "-5000.00" }] });
    expect(cf.financing.total).toBe("30000.00");
    expect(cf.unclassified).toMatchObject({ total: "-2000.00", items: [{ label: "1500 Advances & Prepayments", amount: "-2000.00" }] });
    expect(JSON.stringify(cf)).not.toMatch(/Cash deposited|Test Bank/);
    // The opening balance itself (Dr cash / Cr 3900) is shown as unclassified when inside the period.
    const fromStart = await cashFlow("2026-07-01", "2026-12-31");
    expect(fromStart.unclassified.items).toContainEqual({ label: "3900 Opening Balance Equity", amount: "100000.00" });
    expect(fromStart.reconciles).toBe(true);
  });

  it("general ledger runs a balance from the opening; cash position lists every account", async () => {
    const gl = await generalLedger(id.cash, "2026-12-01", "2026-12-31");
    expect(gl.opening).toBe("100000.00");
    expect(gl.closing).toBe("82500.00");
    expect(gl.rows.at(-1)!.balance).toBe("82500.00");
    const pos = await cashPosition("2026-12-31");
    expect(pos.total).toBe("122500.00");
    expect(pos.rows.map((r) => r.name)).toEqual(expect.arrayContaining(["Cash in Hand", "Test Bank"]));
  });

  it("refuses periods longer than five years", () => {
    expect(() => assertRange("2020-01-01", "2026-12-31")).toThrow(/five years/);
    expect(() => assertRange("2026-12-31", "2026-12-01")).toThrow(/on or before/);
  });
});

describe("report API", () => {
  it("needs reports permissions; ledgers also need accounting view; CSV needs export and is audited", async () => {
    const dataEntry = await userWithRole("DATA_ENTRY_OPERATOR");
    expect((await call(reportGet, "/api/v1/accounting/reports/trial-balance", dataEntry, { params: { report: "trial-balance" } })).status).toBe(403);
    const reportsOnly = await userWithCustomRole("REPORTS_ONLY", [["reports", "VIEW"]]);
    expect((await call(reportGet, "/api/v1/accounting/reports/trial-balance", reportsOnly, { params: { report: "trial-balance" } })).status).toBe(200);
    expect((await call(reportGet, `/api/v1/accounting/reports/general-ledger?accountId=${id.cash}`, reportsOnly, { params: { report: "general-ledger" } })).status).toBe(403);
    expect((await call(reportGet, "/api/v1/accounting/reports/trial-balance?format=csv", reportsOnly, { params: { report: "trial-balance" } })).status).toBe(403);
    expect((await call(reportGet, "/api/v1/accounting/reports/nope", acct, { params: { report: "nope" } })).status).toBe(404);

    const res = await call(reportGet, "/api/v1/accounting/reports/voucher-register?from=2026-12-01&to=2026-12-31&format=csv", acct, { params: { report: "voucher-register" } });
    expect(res.status).toBe(200);
    expect(res.text).toContain("'=Office desk"); // formula injection neutralised
    expect(await prisma.auditLog.count({ where: { action: "EXPORT", entity: "Report", entityId: "voucher-register", userId: acct.user.id } })).toBe(1);
    const gl = await call(reportGet, `/api/v1/accounting/reports/general-ledger?accountId=${id.cash}&from=2026-12-01&to=2026-12-31`, acct, { params: { report: "general-ledger" } });
    expect((gl.json.data as { closing: string }).closing).toBe("82500.00");
  });
});

describe("db:verify on these books (Step 10)", () => {
  it("passes every integrity check, Phase 4 checks included", async () => {
    const results = await runChecks(process.env.DATABASE_URL!);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });
});
