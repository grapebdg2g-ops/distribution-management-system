import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { postJournal, reverseJournal } from "@/server/posting/journal";
import { getDashboard } from "@/server/modules/dashboard/queries";
import { freshDb, superAdmin, TODAY } from "../helpers";

let userId: string;

describe("dashboard on an empty database", () => {
  beforeAll(async () => {
    await freshDb();
  });

  it("shows zeros, not invented numbers", async () => {
    const d = await getDashboard(TODAY);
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
    userId = (await superAdmin()).user.id;
    const wh = await prisma.warehouse.findFirstOrThrow({ where: { isDefault: true } });
    const walkIn = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    const c1 = await prisma.customer.create({ data: { code: "C1", name: "Rahim Store", mobile: "01711111111", type: "RETAIL", defaultTier: "RETAIL" } });
    const c2 = await prisma.customer.create({ data: { code: "C2", name: "Dhaka Dealers", mobile: "01722222222", type: "WHOLESALE", defaultTier: "WHOLESALE" } });
    const s1 = await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01811111111" } });
    await prisma.employee.create({ data: { code: "E1", name: "Delivery Staff" } });

    // Bank money account
    const bankGroup = await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "1120" } });
    const bankCoa = await prisma.chartOfAccount.create({ data: { code: "1121", name: "DBBL Current", type: "ASSET", normalBalance: "DEBIT", parentId: bankGroup.id } });
    await prisma.moneyAccount.create({ data: { name: "DBBL Current A/C", kind: "BANK", coaId: bankCoa.id } });

    // Products: one low on stock
    const cat = await prisma.productCategory.create({ data: { name: "Lights" } });
    const unit = await prisma.unit.findUniqueOrThrow({ where: { name: "Piece" } });
    const p1 = await prisma.product.create({ data: { code: "P1", name: "LED Bulb 12W", categoryId: cat.id, unitId: unit.id, purchasePrice: "100", wholesalePrice: "120", retailPrice: "130", minStock: "50" } });
    const p2 = await prisma.product.create({ data: { code: "P2", name: "Tube Light", categoryId: cat.id, unitId: unit.id, purchasePrice: "200", wholesalePrice: "230", retailPrice: "250", minStock: "5" } });
    await prisma.inventory.create({ data: { warehouseId: wh.id, productId: p1.id, qtyOnHand: "10", avgCost: "100" } });
    await prisma.inventory.create({ data: { warehouseId: wh.id, productId: p2.id, qtyOnHand: "40", avgCost: "200" } });

    // Posted sales today (simulating the Phase 3 sales engine): cash 1,300 / credit 2,400 / partial 1,000 (paid 400)
    const sale = (no: string, customerId: string, channel: "RETAIL" | "WHOLESALE", total: string, paid: string, productId: string, q: string, date = TODAY) =>
      prisma.sale.create({
        data: {
          invoiceNo: no, date: new Date(`${date}T00:00:00Z`), channel, customerId, warehouseId: wh.id, subtotal: total, grandTotal: total, paidAtSale: paid,
          status: "POSTED", createdById: userId, postedAt: new Date(),
          paymentStatus: paid === "0" ? "UNPAID" : paid === total ? "PAID" : "PARTIAL",
          items: { create: [{ productId, qty: q, rate: "100", listRate: "100", lineTotal: total }] },
        },
      });
    await sale("INV-1", walkIn.id, "RETAIL", "1300.00", "1300.00", p1.id, "10");
    await sale("INV-2", c2.id, "WHOLESALE", "2400.00", "0", p2.id, "10");
    await sale("INV-3", c1.id, "RETAIL", "1000.00", "400.00", p1.id, "8");
    await sale("INV-OLD", c1.id, "RETAIL", "500.00", "500.00", p1.id, "4", "2026-11-20");
    await prisma.sale.create({ data: { invoiceNo: "DRAFT-1", date: new Date(`${TODAY}T00:00:00Z`), channel: "RETAIL", customerId: c1.id, warehouseId: wh.id, subtotal: "999", grandTotal: "999", status: "DRAFT", createdById: userId } });

    await withTx(async (tx) => {
      // Opening cash (yesterday)
      await postJournal(tx, { date: "2026-12-14", source: "OPENING_BALANCE", narration: "Opening cash", userId, lines: [{ account: { key: "CASH" }, debit: "10000" }, { account: { key: "OPENING_EQUITY" }, credit: "10000" }] });
      // Supplier payable 5,000; customer opening due for c1
      await postJournal(tx, { date: "2026-12-14", source: "OPENING_BALANCE", sourceId: "s1", narration: "Supplier opening", userId, lines: [{ account: { key: "OPENING_EQUITY" }, debit: "5000" }, { account: { key: "AP" }, credit: "5000", supplierId: s1.id }] });
      // Today: receipts 1,700 (cash sale + partial), customer c2 owes 2,400, c1 owes 600; c1 then overpays → advance
      await postJournal(tx, { date: TODAY, source: "SALE", sourceId: "INV-2", narration: "Credit sale", userId, lines: [{ account: { key: "AR" }, debit: "2400", customerId: c2.id }, { account: { key: "SALES_WHOLESALE" }, credit: "2400" }] });
      await postJournal(tx, { date: TODAY, source: "SALE", sourceId: "INV-3", narration: "Partial sale", userId, lines: [{ account: { key: "AR" }, debit: "1000", customerId: c1.id }, { account: { key: "SALES_RETAIL" }, credit: "1000" }] });
      await postJournal(tx, { date: TODAY, source: "CUSTOMER_COLLECTION", sourceId: "MR-1", narration: "Paid at sale", userId, lines: [{ account: { key: "CASH" }, debit: "1700" }, { account: { key: "AR" }, credit: "400", customerId: c1.id }, { account: { key: "SALES_RETAIL" }, credit: "1300" }] });
      await postJournal(tx, { date: TODAY, source: "CUSTOMER_COLLECTION", sourceId: "MR-2", narration: "Overpayment", userId, lines: [{ account: { key: "CASH" }, debit: "1000" }, { account: { key: "AR" }, credit: "1000", customerId: c1.id }] });
      // Payment to supplier 2,000; expense 300
      await postJournal(tx, { date: TODAY, source: "SUPPLIER_PAYMENT", sourceId: "SP-1", narration: "Supplier paid", userId, lines: [{ account: { key: "AP" }, debit: "2000", supplierId: s1.id }, { account: { key: "CASH" }, credit: "2000" }] });
      await postJournal(tx, { date: TODAY, source: "EXPENSE", sourceId: "EXP-1", narration: "Tea", userId, lines: [{ account: { id: (await tx.chartOfAccount.findUniqueOrThrow({ where: { code: "6700" } })).id }, debit: "300" }, { account: { key: "CASH" }, credit: "300" }] });
      // Contra: deposit 4,000 cash to bank (must NOT count as received/paid)
      await postJournal(tx, { date: TODAY, source: "VOUCHER", sourceId: "CV-1", narration: "Bank deposit", userId, lines: [{ account: { id: bankCoa.id }, debit: "4000" }, { account: { key: "CASH" }, credit: "4000" }] });
    });
    // A receipt that was reversed (excluded from today's received/paid; balances net to zero)
    const wrong = await withTx((tx) => postJournal(tx, { date: TODAY, source: "INCOME", sourceId: "INC-1", narration: "Wrong", userId, lines: [{ account: { key: "CASH" }, debit: "999" }, { account: { key: "OTHER_INCOME" }, credit: "999" }] }));
    await withTx((tx) => reverseJournal(tx, wrong.id, { date: TODAY, reason: "Entered twice", userId }));
  });

  it("computes profile counts", async () => {
    const d = await getDashboard(TODAY);
    expect(d.profile).toEqual({ retailers: 2, suppliers: 1, staff: 1 });
  });

  it("classifies today's posted sales as cash / credit / due (drafts excluded)", async () => {
    const d = await getDashboard(TODAY);
    expect(d.salesToday).toEqual({ total: "4700.00", cash: "1300.00", credit: "2400.00", due: "1000.00", dueOutstanding: "3000.00", invoices: 3 });
  });

  it("computes cash received/paid excluding contra transfers and reversed entries", async () => {
    const d = await getDashboard(TODAY);
    expect(d.cashToday.received).toBe("2700.00"); // 1,700 + 1,000
    expect(d.cashToday.paid).toBe("2300.00"); // 2,000 + 300
    // Balance across all money accounts: 10,000 + 2,700 − 2,300 (contra and reversal net to zero)
    expect(d.cashToday.balance).toBe("10400.00");
    const cash = d.accountBalances.find((a) => a.kind === "CASH")!;
    const bank = d.accountBalances.find((a) => a.kind === "BANK")!;
    expect(cash.balance).toBe("6400.00");
    expect(bank.balance).toBe("4000.00");
  });

  it("derives dues and advances from the ledger", async () => {
    const d = await getDashboard(TODAY);
    expect(d.overall.supplierDues).toBe("3000.00");
    expect(d.overall.customerDues).toBe("2400.00"); // c2
    expect(d.overall.customerAdvances).toBe("400.00"); // c1: 1,000 − 400 − 1,000 = −400
    expect(d.overall.srBalance).toBe("0");
  });

  it("builds charts, progress and top lists", async () => {
    const d = await getDashboard(TODAY);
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
    const d = await getDashboard(TODAY);
    expect(d.lowStock.total).toBe(1);
    expect(d.lowStock.rows[0]).toMatchObject({ code: "P1", qty: "10.000", minStock: "50.000", unit: "pcs" });
  });

  it("shows recent journal entries including the reversal", async () => {
    const d = await getDashboard(TODAY);
    expect(d.recentTransactions[0].source).toBe("REVERSAL");
  });
});
