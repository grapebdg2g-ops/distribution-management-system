/**
 * Randomised end-to-end check of the costing rules. A seeded generator runs a long mixed sequence of
 * purchases (discounts, landed costs split by value and by quantity, free goods, fractional kg),
 * partial and full returns, stock adjustments, supplier payments and purchase reversals. The books
 * are then checked against an independent replay of the stock ledger:
 *   - weighted average cost after every movement, quantity running balances
 *   - outbound movements valued at the average cost (or the whole remaining value when emptied)
 *   - landed-cost shares add up exactly, follow the chosen basis, and returns never exceed a line
 *   - Inventory GL = stock ledger value; supplier payable (AP) = purchases − returns − payments
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createPurchase, postPurchase, recordSupplierPayment, reversePurchase } from "@/server/modules/purchases/service";
import { createPurchaseReturn, postPurchaseReturn } from "@/server/modules/purchases/returns";
import { createAdjustment, decideAdjustment, submitAdjustment, valuationCheck } from "@/server/modules/stock/service";
import { supplierBalances } from "@/server/modules/suppliers/service";
import { systemAccount } from "@/server/posting/accounts";
import { accountBalance } from "@/server/posting/ledger";
import { D, cost, dec, money } from "@/lib/money";
import { allocate } from "@/lib/purchase-calc";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, fundAccount, makeProduct, meta, superAdmin, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

type Dec = InstanceType<typeof D>;
const DATE = "2026-12-10"; // one date for everything: nothing is back-dated

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

let admin: AuthContext;
let maker: AuthContext;
let checker: AuthContext;
let cashId: string;
const suppliers: string[] = [];
const products: { id: string; kg: boolean }[] = [];
const stats = { purchases: 0, reversals: 0, returns: 0, adjustments: 0, payments: 0, refused: 0 };

async function expectedRule<T>(p: Promise<T>): Promise<T | null> {
  try { return await p; } catch (e) {
    const code = (e as { code?: string }).code;
    if (code !== "BUSINESS_RULE") throw e; // only a business-rule refusal (e.g. not enough stock) is acceptable
    stats.refused++;
    return null;
  }
}

beforeAll(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  maker = (await userWithRole("DATA_ENTRY_OPERATOR")).auth;
  checker = (await userWithRole("ADMIN")).auth;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "10000000");
  for (let i = 1; i <= 2; i++) suppliers.push((await prisma.supplier.create({ data: { code: `S${i}`, companyName: `Supplier ${i}`, mobile: `0171111111${i}` } })).id);
  for (let i = 0; i < 4; i++) products.push({ id: (await makeProduct({ name: `Item ${i}`, kg: i === 3 })).id, kg: i === 3 });

  const r = rng(Number(process.env.COSTING_SEED ?? 20261216)); // COSTING_SEED=… explores other sequences
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const amount = (max: number) => (Math.round(r() * max * 100) / 100).toFixed(2);
  const qtyFor = (p: { kg: boolean }, max: number) => (p.kg ? (Math.round((0.5 + r() * max) * 1000) / 1000).toFixed(3) : String(1 + Math.floor(r() * max)));
  const stockOf = async (productId: string) => dec((await prisma.inventory.findFirst({ where: { productId } }))?.qtyOnHand.toString() ?? "0");

  for (let step = 0; step < 70; step++) {
    const op = r();
    if (op < 0.35 || step < 4) {
      // Purchase: 1–3 lines, sometimes free goods, invoice discount, supplier-billed and cash-paid costs.
      const basis = r() < 0.5 ? "BY_VALUE" : "BY_QUANTITY";
      await prisma.systemSetting.upsert({ where: { key: "purchase.landedCostAllocation" }, update: { value: basis }, create: { key: "purchase.landedCostAllocation", value: basis, group: "BUSINESS", updatedById: admin.user.id } });
      const lines = [...products].sort(() => r() - 0.5).slice(0, 1 + Math.floor(r() * 3)).map((p) => ({ productId: p.id, qty: qtyFor(p, 40), rate: r() < 0.1 ? "0" : amount(250) }));
      const subtotal = lines.reduce((a, l) => a.plus(money(dec(l.qty).times(l.rate))), new D(0));
      const costs = [
        ...(r() < 0.6 ? [{ description: "Transport", amount: amount(300) }] : []),
        ...(r() < 0.4 ? [{ description: "Labour", amount: amount(120), paidFromAccountId: cashId }] : []),
      ].filter((c) => dec(c.amount).gt(0));
      const discount = r() < 0.5 ? money(subtotal.times(r() * 0.1)).toFixed(2) : "0";
      const p = await createPurchase(admin, { date: DATE, supplierId: pick(suppliers), discount, items: lines, costs }, meta);
      const paid = r() < 0.3 ? money(subtotal.times(0.3)).toFixed(2) : "0";
      await postPurchase(admin, p.id, dec(paid).gt(0) ? { paidAmount: paid, moneyAccountId: cashId } : {}, meta);
      stats.purchases++;
      // Sometimes reverse it straight away (allowed only while it is the latest movement and unpaid).
      if (r() < 0.12 && dec(paid).isZero()) { if (await expectedRule(reversePurchase(admin, p.id, { date: DATE, reason: "Entered twice" }, meta))) stats.reversals++; }
    } else if (op < 0.6) {
      // Return part (or the rest) of a random posted purchase line.
      const items = await prisma.purchaseItem.findMany({ where: { purchase: { status: "POSTED" } }, include: { product: { include: { unit: true } } } });
      if (!items.length) continue;
      const it = pick(items);
      const done = await prisma.purchaseReturnItem.aggregate({ where: { purchaseItemId: it.id, return: { status: "POSTED" } }, _sum: { qty: true } });
      const left = dec(it.qty.toString()).minus(dec((done._sum.qty ?? 0).toString()));
      if (left.lte(0)) continue;
      const q = r() < 0.3 ? left : D.max(it.product.unit.allowDecimal ? left.times(r()).toDecimalPlaces(3) : left.times(r()).floor(), it.product.unit.allowDecimal ? "0.001" : "1");
      const ret = await createPurchaseReturn(admin, { purchaseId: it.purchaseId, date: DATE, reason: "Random return", refundAccountId: r() < 0.3 ? cashId : null, items: [{ purchaseItemId: it.id, qty: q.toString() }] }, meta);
      if (await expectedRule(postPurchaseReturn(admin, ret.id, meta))) stats.returns++;
    } else if (op < 0.85) {
      // Adjustment approved by another user: a loss at average cost or a gain at a stated cost.
      const p = pick(products);
      const have = await stockOf(p.id);
      const loss = r() < 0.6 && have.gt(0);
      const q = loss ? (r() < 0.2 ? have : D.min(have, dec(qtyFor(p, 5)))) : dec(qtyFor(p, 5));
      const reason = loss ? pick(["DAMAGE", "EXPIRY", "LOSS", "CORRECTION"]) : "CORRECTION";
      const a = await createAdjustment(maker, { date: DATE, reason, items: [{ productId: p.id, qty: (loss ? q.negated() : q).toString(), ...(loss ? {} : { unitCost: amount(200) }) }] }, meta);
      await submitAdjustment(maker, a.id, meta);
      if (await expectedRule(decideAdjustment(checker, a.id, "APPROVED", null, meta))) stats.adjustments++;
    } else {
      await recordSupplierPayment(admin, { supplierId: pick(suppliers), date: DATE, moneyAccountId: cashId, amount: amount(900), confirmDuplicate: true }, meta);
      stats.payments++;
    }
  }
}, 240_000);

describe("costing reconciliation over a random sequence of documents", () => {
  it("exercised every kind of document", () => {
    console.info("costing sequence:", JSON.stringify(stats));
    expect(stats.purchases).toBeGreaterThan(10);
    expect(stats.returns).toBeGreaterThan(3);
    expect(stats.adjustments).toBeGreaterThan(3);
    expect(stats.payments).toBeGreaterThan(2);
  });

  it("weighted average cost and running balances match an independent replay of every movement", async () => {
    for (const p of products) {
      const moves = await prisma.stockMovement.findMany({ where: { productId: p.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
      let q: Dec = new D(0), v: Dec = new D(0), avg: Dec = new D(0);
      for (const m of moves) {
        const mq = dec(m.qty.toString()), mv = dec(m.totalCost.toString());
        if (mq.gt(0)) {
          q = q.plus(mq); v = v.plus(mv);
          avg = q.gt(0) ? cost(v.div(q)) : cost(mv.div(mq));
        } else {
          const out = mq.abs();
          const emptied = q.minus(out).isZero();
          // Average-cost issues (adjustments, reversals of returns excepted) take qty × avg, or all that is left.
          if (m.type !== "PURCHASE_RETURN" && m.reversalOfId === null) expect(mv.abs().toFixed(2)).toBe(emptied ? v.toFixed(2) : money(out.times(avg)).toFixed(2));
          if (emptied) expect(mv.abs().toFixed(2)).toBe(v.toFixed(2)); // nothing is left behind
          q = q.minus(out); v = v.plus(mv);
          if (q.gt(0)) avg = cost(v.div(q));
        }
        expect(m.qtyAfter.toString(), `qtyAfter of movement ${m.id}`).toBe(dec(q).toString());
        expect(dec(m.avgCostAfter.toString()).toFixed(4), `avgCostAfter of movement ${m.id}`).toBe(avg.toFixed(4));
        expect(q.gte(0)).toBe(true); // negative stock is not allowed by default
        if (q.isZero()) expect(v.toFixed(2)).toBe("0.00");
      }
      const inv = await prisma.inventory.findFirstOrThrow({ where: { productId: p.id } });
      expect(dec(inv.qtyOnHand.toString()).toString()).toBe(q.toString());
      expect(dec(inv.avgCost.toString()).toFixed(4)).toBe(avg.toFixed(4));
    }
  });

  it("landed-cost shares add up exactly and follow the basis", async () => {
    const posted = await prisma.purchase.findMany({ where: { status: { in: ["POSTED", "REVERSED"] } }, include: { items: true, costs: true } });
    for (const p of posted) {
      const direct = p.costs.filter((c) => c.paidFromAccountId).reduce((a, c) => a.plus(dec(c.amount.toString())), new D(0));
      const landed = p.items.reduce((a, i) => a.plus(dec(i.landedValue.toString())), new D(0));
      const net = p.items.reduce((a, i) => a.plus(dec(i.netValue.toString())), new D(0));
      expect(landed.toFixed(2)).toBe(dec(p.grandTotal.toString()).plus(direct).toFixed(2));
      expect(net.toFixed(2)).toBe(dec(p.subtotal.toString()).minus(dec(p.discount.toString())).toFixed(2));
      for (const i of p.items) expect(dec(i.landedValue.toString()).gte(dec(i.netValue.toString()))).toBe(true);
      const moved = await prisma.stockMovement.aggregate({ where: { sourceType: "PURCHASE", sourceId: p.id }, _sum: { totalCost: true } });
      expect(dec((moved._sum.totalCost ?? 0).toString()).toFixed(2)).toBe(landed.toFixed(2));
      // The basis stored on the purchase reproduces its cost shares exactly (the setting changed during the run).
      expect(p.costAllocation).not.toBeNull();
      const items = [...p.items].sort((x, y) => (x.id < y.id ? -1 : 1)); // the order posting uses
      const weights = items.map((i) => dec((p.costAllocation === "BY_QUANTITY" ? i.qty : i.lineTotal).toString()));
      const shares = allocate(dec(p.additionalCost.toString()), weights);
      expect(items.map((i) => dec(i.landedValue.toString()).minus(dec(i.netValue.toString())).toFixed(2))).toEqual(shares.map((x) => x.toFixed(2)));
    }
    const bases = new Set(posted.map((p) => p.costAllocation));
    expect(bases.size).toBe(2); // both bases were exercised
  });

  it("returns never exceed a purchase line and a fully returned line is cleared exactly", async () => {
    const items = await prisma.purchaseItem.findMany({ where: { purchase: { status: "POSTED" } } });
    let full = 0;
    for (const it of items) {
      const rets = await prisma.purchaseReturnItem.findMany({ where: { purchaseItemId: it.id, return: { status: "POSTED" } } });
      if (!rets.length) continue;
      const qty = rets.reduce((a, x) => a.plus(dec(x.qty.toString())), new D(0));
      const credit = rets.reduce((a, x) => a.plus(dec(x.lineTotal.toString())), new D(0));
      const moved = await prisma.stockMovement.aggregate({ where: { sourceType: "PURCHASE_RETURN", sourceLineId: { in: rets.map((x) => x.id) } }, _sum: { totalCost: true } });
      const value = dec((moved._sum.totalCost ?? 0).toString()).abs();
      expect(qty.lte(dec(it.qty.toString()))).toBe(true);
      expect(credit.lte(dec(it.netValue.toString()))).toBe(true);
      expect(rets.every((x) => dec(x.lineTotal.toString()).gte(0))).toBe(true);
      if (qty.eq(dec(it.qty.toString()))) { full++; expect(credit.toFixed(2)).toBe(dec(it.netValue.toString()).toFixed(2)); expect(value.lte(dec(it.landedValue.toString()))).toBe(true); }
    }
    expect(full).toBeGreaterThan(0);
  });

  it("Inventory GL equals the stock ledger, supplier payables reconcile, and every ledger check passes", async () => {
    expect(await valuationCheck()).toMatchObject({ matches: true });
    const invGl = await accountBalance(prisma, (await systemAccount(prisma, "INVENTORY")).id);
    const stock = await prisma.stockMovement.aggregate({ _sum: { totalCost: true } });
    expect(invGl.toFixed(2)).toBe(dec((stock._sum.totalCost ?? 0).toString()).toFixed(2));

    const bal = await supplierBalances(prisma, suppliers);
    for (const s of suppliers) {
      const bought = await prisma.purchase.aggregate({ where: { supplierId: s, status: "POSTED" }, _sum: { grandTotal: true } });
      const returned = await prisma.purchaseReturn.aggregate({ where: { supplierId: s, status: "POSTED", refundAccountId: null }, _sum: { total: true } });
      const paid = await prisma.purchasePayment.aggregate({ where: { supplierId: s, status: "POSTED" }, _sum: { amount: true } });
      const expected = dec((bought._sum.grandTotal ?? 0).toString()).minus(dec((returned._sum.total ?? 0).toString())).minus(dec((paid._sum.amount ?? 0).toString()));
      expect(bal.get(s) ?? "0.00").toBe(expected.toFixed(2));
    }
    expect((await runChecks(process.env.DATABASE_URL!)).filter((x) => !x.ok)).toEqual([]);
  });
});
