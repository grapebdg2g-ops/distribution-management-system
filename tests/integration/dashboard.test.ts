import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { postJournal } from "@/server/posting/journal";
import { recordExpenseIncome } from "@/server/modules/accounting/expenses";
import { reverseDocument } from "@/server/modules/accounting/reversals";
import { getDashboard, type DashboardData } from "@/server/modules/dashboard/queries";
import { createCustomer } from "@/server/modules/customers/service";
import { createSale, postSale } from "@/server/modules/sales/service";
import { createSalesPayment } from "@/server/modules/sales/payments";
import { freshDb, fundAccount, makeSellable, meta, receiveStock, superAdmin, TODAY } from "../helpers";

let userId: string;

/** The dashboard as the Super Admin sees it: every section present. */
type Full = { [K in keyof DashboardData]: NonNullable<DashboardData[K]> };
async function dash() {
  return (await getDashboard((await superAdmin()).auth, TODAY)) as Full;
}

describe("dashboard on an empty database", () => {
  beforeAll(async () => {
    await freshDb();
  });

  it("shows zeros, not invented numbers", async () => {
    const d = await dash();
    expect(d.profile).toEqual({ retailers: 0, suppliers: 0, staff: 0 }); // walk-in customer excluded
    expect(d.salesToday.total).toBe("0");
    expect(d.cashToday).toEqual({ received: "0", paid: "0", balance: "0" });
    expect(d.overall.customerDues).toBe("0");
    expect(d.dailySales).toHaveLength(30);
    expect(d.monthlySales).toHaveLength(12);
    expect(d.monthlySales.at(-1)!.month).toBe("2026-12");
    expect(d.accountBalances).toEqual([{ id: expect.any(String), name: "Cash in Hand", kind: "CASH", balance: "0" }]);
    expect(d.recentSales).toEqual([]);
    expect(d.lowStock.total).toBe(0);
  });
});

describe("dashboard with posted records", () => {
  beforeAll(async () => {
    await freshDb();
    const admin = (await superAdmin()).auth;
    userId = admin.user.id;
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    const c1 = await createCustomer(admin, { name: "Rahim Store", mobile: "01711111111", type: "RETAIL", defaultTier: "RETAIL", creditLimit: "50000" }, meta);
    const c2 = await createCustomer(admin, { name: "Dhaka Dealers", mobile: "01722222222", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "50000" }, meta);
    await prisma.employee.create({ data: { code: "E1", name: "Delivery Staff" } });
    const cash = await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } });
    await fundAccount(cash.id, "10000", "2026-11-01");

    // Bank money account
    const bankGroup = await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "1120" } });
    const bankCoa = await prisma.chartOfAccount.create({ data: { code: "1121", name: "DBBL Current", type: "ASSET", normalBalance: "DEBIT", parentId: bankGroup.id } });
    await prisma.moneyAccount.create({ data: { name: "DBBL Current A/C", kind: "BANK", coaId: bankCoa.id } });

    // Products bought on credit from one supplier (AP 3,200 + 10,000); the bulb ends low on stock
    const p1 = await makeSellable({ name: "LED Bulb 12W", wholesale: "120", retail: "130", minStock: "50" });
    const p2 = await makeSellable({ name: "Tube Light", wholesale: "240", retail: "250", minStock: "5" });
    await receiveStock(p1.id, "32", "100", "2026-11-01");
    await receiveStock(p2.id, "50", "200", "2026-11-01");

    // Invoices posted through the sales engine
    const sell = async (customerId: string, channel: "RETAIL" | "WHOLESALE", productId: string, qty: string, paid: string, date = TODAY, invoiceDiscount = "0") => {
      const s = await createSale(admin, { date, customerId, channel, items: [{ productId, qty }], invoiceDiscount }, meta);
      await postSale(admin, s.id, paid === "0" ? {} : { paidAmount: paid, moneyAccountId: cash.id }, meta);
    };
    await sell(c1.id, "RETAIL", p1.id, "4", "500", "2026-11-20", "20"); // 520 − 20 = 500, paid
    await sell(walkIn.id, "RETAIL", p1.id, "10", "1300"); // cash 1,300
    await sell(c2.id, "WHOLESALE", p2.id, "10", "0"); // credit 2,400
    await sell(c1.id, "RETAIL", p1.id, "8", "400", TODAY, "40"); // 1,040 − 40 = 1,000, paid 400
    await createSale(admin, { date: TODAY, customerId: c1.id, channel: "RETAIL", items: [{ productId: p1.id, qty: "1" }] }, meta); // draft: excluded

    // c1 then pays 1,000: 600 settles its invoice, 400 stays as an advance
    await withTx((tx) => createSalesPayment(tx, admin, { customerId: c1.id, date: TODAY, moneyAccountId: cash.id, amount: "1000" }, meta));

    const supplier = await prisma.supplier.findFirstOrThrow({ where: { code: "TSUP" } });
    await withTx(async (tx) => {
      // Payment to supplier 2,000; expense 300
      await postJournal(tx, { date: TODAY, source: "SUPPLIER_PAYMENT", sourceId: "SP-1", narration: "Supplier paid", userId, lines: [{ account: { key: "AP" }, debit: "2000", supplierId: supplier.id }, { account: { key: "CASH" }, credit: "2000" }] });
      await postJournal(tx, { date: TODAY, source: "EXPENSE", sourceId: "EXP-1", narration: "Tea", userId, lines: [{ account: { id: (await tx.chartOfAccount.findUniqueOrThrow({ where: { code: "6700" } })).id }, debit: "300" }, { account: { key: "CASH" }, credit: "300" }] });
      // Contra: deposit 4,000 cash to bank (must NOT count as received/paid)
      await postJournal(tx, { date: TODAY, source: "VOUCHER", sourceId: "CV-1", narration: "Bank deposit", userId, lines: [{ account: { id: bankCoa.id }, debit: "4000" }, { account: { key: "CASH" }, credit: "4000" }] });
    });
    // A receipt that was reversed (excluded from today's received/paid; balances net to zero)
    const income = await prisma.incomeCategory.findFirstOrThrow({ where: { isActive: true } });
    const wrong = await recordExpenseIncome(admin, "INCOME", { date: TODAY, categoryId: income.id, moneyAccountId: cash.id, amount: "999" }, meta);
    await reverseDocument(admin, "Income", wrong.id, { reason: "Entered twice" }, meta);
  });

  it("computes profile counts", async () => {
    const d = await dash();
    expect(d.profile).toEqual({ retailers: 2, suppliers: 1, staff: 1 });
  });

  it("classifies today's posted sales as cash / credit / due (drafts excluded)", async () => {
    const d = await dash();
    expect(d.salesToday).toEqual({ total: "4700.00", cash: "1300.00", credit: "2400.00", due: "1000.00", dueOutstanding: "3000.00", invoices: 3 });
  });

  it("computes cash received/paid excluding contra transfers and reversed entries", async () => {
    const d = await dash();
    expect(d.cashToday.received).toBe("2700.00"); // 1,700 + 1,000
    expect(d.cashToday.paid).toBe("2300.00"); // 2,000 + 300
    // Balance across all money accounts: 10,000 + 500 (November) + 2,700 − 2,300 (contra and reversal net to zero)
    expect(d.cashToday.balance).toBe("10900.00");
    const cash = d.accountBalances.find((a) => a.kind === "CASH")!;
    const bank = d.accountBalances.find((a) => a.kind === "BANK")!;
    expect(cash.balance).toBe("6900.00");
    expect(bank.balance).toBe("4000.00");
  });

  it("derives dues and advances from the ledger", async () => {
    const d = await dash();
    expect(d.overall.supplierDues).toBe("11200.00"); // 13,200 bought − 2,000 paid
    expect(d.overall.customerDues).toBe("2400.00"); // c2
    expect(d.overall.customerAdvances).toBe("400.00"); // c1: 1,000 − 400 − 1,000 = −400 (November invoice paid)
    expect(d.overall.srBalance).toBe("0");
  });

  it("builds charts, progress and top lists", async () => {
    const d = await dash();
    expect(d.dailySales.at(-1)).toEqual({ day: TODAY, total: "4700.00" });
    expect(d.monthlySales.at(-1)).toEqual({ month: "2026-12", total: "4700.00" });
    expect(d.monthlySales.at(-2)).toEqual({ month: "2026-11", total: "500.00" });
    expect(d.progress.monthToDate).toBe("4700.00");
    expect(d.progress.previousMonthToDate).toBe("0"); // INV-OLD is on 20 Nov, after the 15th
    expect(d.topProducts[0].name).toBe("Tube Light");
    expect(d.topRetailers.map((r) => r.name)).toEqual(["Dhaka Dealers", "Rahim Store"]); // walk-in excluded
    expect(d.recentSales).toHaveLength(4);
  });

  it("lists low stock items", async () => {
    const d = await dash();
    expect(d.lowStock.total).toBe(1);
    expect(d.lowStock.rows[0]).toMatchObject({ name: "LED Bulb 12W", qty: "10.000", minStock: "50.000", unit: "pcs" });
  });

  it("shows recent journal entries including the reversal", async () => {
    const d = await dash();
    expect(d.recentTransactions[0].source).toBe("REVERSAL");
  });
});
