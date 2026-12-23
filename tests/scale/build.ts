/**
 * Two years of synthetic trading for the scale test. Everything is posted through the application's own services, so every rule and
 * database guard applies and the figures are real postings. Test database only; invented names and numbers.
 *
 * The work is split into lanes with their own products, customers, SR/DSR, supplier and bank account. A lane goes through the days in
 * order (stock may not be back-dated); lanes run side by side.
 */
import { prisma } from "@/server/db";
import { addDaysISO } from "@/lib/dates";
import type { AuthContext } from "@/server/auth/session";
import { createCustomer } from "@/server/modules/customers/service";
import { createPurchase, postPurchase, recordSupplierPayment } from "@/server/modules/purchases/service";
import { createPurchaseReturn, postPurchaseReturn } from "@/server/modules/purchases/returns";
import { createMoneyAccount } from "@/server/modules/accounting/money-accounts";
import { recordExpenseIncome } from "@/server/modules/accounting/expenses";
import { createCollection, reverseCollection } from "@/server/modules/sales/collections";
import { createSalesReturn, postSalesReturn } from "@/server/modules/sales/returns";
import { createSale, postSale, reverseSale } from "@/server/modules/sales/service";
import { createFinancialYear } from "@/server/modules/settings/service";
import { calculateStatement, createRule, submitStatement } from "@/server/modules/sr/commission";
import { setCustomerRep } from "@/server/modules/sr/assignments";
import { createDeposit } from "@/server/modules/sr/deposits";
import { createFieldCollection, postFieldCollection } from "@/server/modules/sr/field-collections";
import { createRep } from "@/server/modules/sr/service";
import { createTarget } from "@/server/modules/sr/targets";
import { decide } from "@/server/modules/approvals/decide";
import { freshDb, fundAccount, meta, superAdmin, userWithRole } from "../helpers";

export const FROM = "2025-01-01";
export const TO = "2026-12-15";
export const LANES = 8;

/** Repeatable "random" numbers (mulberry32): the same database every run. */
function random(seed: number) {
  let a = seed;
  return (n: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

export async function buildScaleDb(o: { salesPerLaneDay: number; productsPerLane: number; customersPerLane: number; until?: string }) {
  await freshDb();
  const { auth: admin } = await superAdmin();
  const maker = await userWithRole("ACCOUNTANT");
  const checker = await userWithRole("ACCOUNTANT");
  await createFinancialYear(admin, { name: "FY 2024-25", startDate: "2024-07-01", endDate: "2025-06-30" }, meta);
  await createFinancialYear(admin, { name: "FY 2025-26", startDate: "2025-07-01", endDate: "2026-06-30" }, meta);
  await prisma.systemSetting.upsert({ where: { key: "posting.journalApprovalThreshold" }, update: { value: "100000000" }, create: { key: "posting.journalApprovalThreshold", value: "100000000", group: "BUSINESS" } });
  const unit = await prisma.unit.findUniqueOrThrow({ where: { name: "Piece" } });
  const expense = await prisma.expenseCategory.findFirstOrThrow({ where: { name: { contains: "Rent" } } });

  const lanes = [];
  for (let l = 0; l < LANES; l += 1) {
    const n = String(l + 1).padStart(2, "0");
    const category = await prisma.productCategory.create({ data: { name: `Category ${n}` } });
    const brand = await prisma.brand.create({ data: { name: `Brand ${n}` } });
    const area = await prisma.area.create({ data: { name: `Area ${n}`, nameKey: `area ${n}` } });
    const supplier = await prisma.supplier.create({ data: { code: `SC${n}`, companyName: `Synthetic Supplier ${n}`, mobile: `017000000${n}` } });
    const bank = (await createMoneyAccount(admin, { kind: "BANK", name: `Bank ${n}`, bankName: "Synthetic Bank", accountNumber: `0000${n}` }, meta)) as { id: string };
    await fundAccount(bank.id, "900000000", "2024-12-31");
    const rep = await createRep(admin, { name: `Rep ${n}`, type: l % 2 ? "DSR" : "SR", mobile: `019000000${n}`, areaId: area.id }, meta);
    await createRule(admin, { repId: rep.id, rate: "1.5", effectiveFrom: "2024-12-01" }, meta);
    await prisma.product.createMany({
      data: Array.from({ length: o.productsPerLane }, (_, i) => ({
        code: `SP${n}${String(i).padStart(3, "0")}`, name: `Product ${n}-${i}`, categoryId: category.id, brandId: brand.id, unitId: unit.id,
        purchasePrice: "0", wholesalePrice: String(60 + (i % 40) * 5), retailPrice: String(65 + (i % 40) * 5), minStock: "20",
      })),
    });
    const products = await prisma.product.findMany({ where: { categoryId: category.id }, orderBy: { code: "asc" }, select: { id: true, wholesalePrice: true } });
    const customers: string[] = [];
    for (let i = 0; i < o.customersPerLane; i += 1) {
      const c = await createCustomer(admin, { name: `Shop ${n}-${i}`, mobile: `018${n}${String(i).padStart(6, "0")}`, type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "900000000", areaId: area.id }, meta);
      // One customer in ten has no SR / DSR.
      if (i % 10) await setCustomerRep(admin, c.id, { repId: rep.id, reason: "Synthetic route" }, meta);
      customers.push(c.id);
    }
    lanes.push({ l, supplier, bank, rep, products, customers });
  }
  const until = o.until ?? TO;
  await Promise.all(lanes.map((lane) => runLane(lane, { admin, maker: maker.auth, checker: checker.auth, expenseCategoryId: expense.id }, o.salesPerLaneDay, until)));
  await prisma.$executeRawUnsafe("ANALYZE");
}

interface Lane { l: number; supplier: { id: string }; bank: { id: string }; rep: { id: string }; products: { id: string; wholesalePrice: unknown }[]; customers: string[] }
interface Staff { admin: AuthContext; maker: AuthContext; checker: AuthContext; expenseCategoryId: string }

async function runLane(lane: Lane, u: Staff, perDay: number, until: string) {
  const rnd = random(1000 + lane.l);
  const pick = <T,>(xs: T[]) => xs[rnd(xs.length)];
  const cost = (i: number) => String(50 + (i % 40) * 4);
  const buy = async (date: string, qty: string) => {
    const p = await createPurchase(u.admin, { date, supplierId: lane.supplier.id, items: lane.products.map((x, i) => ({ productId: x.id, qty, rate: cost(i) })), costs: [{ description: "Transport", amount: "500" }] }, meta);
    await postPurchase(u.admin, p.id, {}, meta);
    return p.id;
  };
  let stockLevel = 0;
  let held = 0; // field cash not deposited yet
  let last: { id: string; customerId: string }[] = [];
  let day = 0;
  for (let date = FROM; date <= until; date = addDaysISO(date, 1), day += 1) {
    if (day % 30 === 0) {
      const id = await buy(date, stockLevel === 0 ? "400" : String(perDay * 60));
      stockLevel += 1;
      if (day % 90 === 0) {
        const line = await prisma.purchaseItem.findFirstOrThrow({ where: { purchaseId: id } });
        const r = await createPurchaseReturn(u.admin, { purchaseId: id, date, reason: "Torn cartons", items: [{ purchaseItemId: line.id, qty: "2" }] }, meta);
        await postPurchaseReturn(u.admin, r.id, meta);
      }
    }
    for (let k = 0; k < perDay; k += 1) {
      const customerId = pick(lane.customers);
      const first = rnd(lane.products.length);
      const items = [0, 1, 2].map((i) => ({ productId: lane.products[(first + i * 7) % lane.products.length].id, qty: String(1 + rnd(5)), ...(rnd(6) === 0 ? { discount: "3.35" } : {}) }));
      const s = await createSale(u.admin, { date, customerId, channel: "WHOLESALE", items, ...(rnd(8) === 0 ? { invoiceDiscount: "7.77" } : {}), ...(rnd(10) === 0 ? { deliveryCharge: "20" } : {}) }, meta);
      await postSale(u.admin, s.id, rnd(3) === 0 ? { paidAmount: "50", moneyAccountId: lane.bank.id } : {}, meta);
      last.push({ id: s.id, customerId });
    }
    if (day % 3 === 1) await createCollection(u.admin, { date, customerId: pick(last).customerId, moneyAccountId: lane.bank.id, amount: String(300 + rnd(900)) }, meta);
    if (day % 4 === 2) {
      const amount = 200 + rnd(700);
      const customerId = lane.customers[1 + rnd(9)]; // these have the SR / DSR
      const fc = await createFieldCollection(u.maker, { date, customerId, amount: String(amount) }, meta);
      await postFieldCollection(u.checker, fc.id, meta);
      held += amount;
    }
    if (day % 7 === 5) {
      const { id } = pick(last);
      const line = await prisma.saleItem.findFirstOrThrow({ where: { saleId: id, sale: { status: "POSTED" } } }).catch(() => null);
      if (line) {
        const r = await createSalesReturn(u.admin, { date, saleId: id, restock: rnd(4) !== 0, items: [{ saleItemId: line.id, qty: "1" }] }, meta);
        await postSalesReturn(u.admin, r.id, {}, meta);
        last = last.filter((x) => x.id !== id); // one return per invoice
      }
    }
    if (day % 20 === 9) {
      const s = await createSale(u.admin, { date, customerId: lane.customers[0], channel: "WHOLESALE", items: [{ productId: lane.products[0].id, qty: "1" }] }, meta);
      await postSale(u.admin, s.id, {}, meta);
      await reverseSale(u.admin, s.id, { date, reason: "Entered twice" }, meta);
      const c = await createCollection(u.admin, { date, customerId: lane.customers[0], moneyAccountId: lane.bank.id, amount: "11" }, meta);
      await reverseCollection(u.admin, c.id, { date, reason: "Wrong customer" }, meta);
    }
    if (day % 15 === 14) {
      const amount = Math.floor(held * 0.8);
      if (amount > 0) await createDeposit(u.maker, { date, repId: lane.rep.id, moneyAccountId: lane.bank.id, amount: String(amount) }, meta);
      held -= amount;
      await recordSupplierPayment(u.admin, { supplierId: lane.supplier.id, date, moneyAccountId: lane.bank.id, amount: String(20000 + rnd(9000)), confirmDuplicate: true }, meta);
      await recordExpenseIncome(u.admin, "EXPENSE", { date, categoryId: u.expenseCategoryId, moneyAccountId: lane.bank.id, amount: "1500", description: "Synthetic rent" }, meta);
    }
    if (last.length > 60) last = last.slice(-60);
    if (date.endsWith("-01")) {
      if (date > FROM) {
        const st = await calculateStatement(u.maker, { repId: lane.rep.id, month: addDaysISO(date, -1).slice(0, 7) }, meta);
        await decide(u.checker, (await submitStatement(u.maker, st.id, meta)).approvalId, "APPROVED", null, meta);
      }
      if (date >= new Date().toISOString().slice(0, 7)) await createTarget(u.admin, { repId: lane.rep.id, month: date.slice(0, 7), salesTarget: "60000", collectionTarget: "20000" }, meta);
    }
  }
}
