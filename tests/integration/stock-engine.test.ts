import { beforeEach, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { applyStock, planStock, planStockReversal, type StockInput } from "@/server/posting/stock";
import { postJournal } from "@/server/posting/journal";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, superAdmin, makeProduct, mainWarehouse } from "../helpers";

let userId: string;
let warehouseId: string;

beforeEach(async () => {
  await freshDb();
  userId = (await superAdmin()).user.id;
  warehouseId = (await mainWarehouse()).id;
});

/** Post stock with a matching journal, exactly like a document would. */
async function post(input: Omit<StockInput, "warehouseId" | "userId" | "sourceType" | "sourceId"> & { sourceId?: string }) {
  return withTx(async (tx) => {
    const plan = await planStock(tx, { ...input, warehouseId, userId, sourceType: "TEST", sourceId: input.sourceId ?? `t${Math.random()}` });
    const v = plan.totalValue;
    let jeId: string | null = null;
    if (!v.isZero()) {
      const je = await postJournal(tx, {
        date: input.date, source: "STOCK_ADJUSTMENT", sourceId: null, narration: "test", userId,
        lines: v.gt(0)
          ? [{ account: { key: "INVENTORY" }, debit: v }, { account: { key: "OPENING_EQUITY" }, credit: v }]
          : [{ account: { key: "STOCK_LOSS" }, debit: v.abs() }, { account: { key: "INVENTORY" }, credit: v.abs() }],
      });
      jeId = je.id;
    }
    await applyStock(tx, plan, jeId);
    return plan;
  });
}

const inv = (productId: string) => prisma.inventory.findUniqueOrThrow({ where: { warehouseId_productId: { warehouseId, productId } } });

describe("stock engine — weighted average cost", () => {
  it("averages purchases at different costs", async () => {
    const p = await makeProduct();
    await post({ date: "2026-12-01", type: "PURCHASE", lines: [{ productId: p.id, qty: "10", value: "1000" }] }); // 100 each
    await post({ date: "2026-12-02", type: "PURCHASE", lines: [{ productId: p.id, qty: "30", value: "3600" }] }); // 120 each
    const i = await inv(p.id);
    expect(i.qtyOnHand.toString()).toBe("40");
    expect(i.avgCost.toFixed(4)).toBe("115.0000"); // (1000 + 3600) / 40
  });

  it("issues at average cost and leaves no residue when stock reaches zero", async () => {
    const p = await makeProduct();
    await post({ date: "2026-12-01", type: "PURCHASE", lines: [{ productId: p.id, qty: "3", value: "100" }] }); // 33.3333…
    const out1 = await post({ date: "2026-12-02", type: "ADJUSTMENT_OUT", lines: [{ productId: p.id, qty: "-1" }] });
    expect(out1.movements[0].totalCost.toFixed(2)).toBe("-33.33");
    const out2 = await post({ date: "2026-12-03", type: "ADJUSTMENT_OUT", lines: [{ productId: p.id, qty: "-2" }] });
    expect(out2.movements[0].totalCost.toFixed(2)).toBe("-66.67"); // takes the exact remainder
    const sum = await prisma.stockMovement.aggregate({ where: { productId: p.id }, _sum: { totalCost: true } });
    expect(sum._sum.totalCost?.toString()).toBe("0");
    expect((await inv(p.id)).qtyOnHand.toString()).toBe("0");
  });

  it("refuses to issue more than is in stock (no unauthorised negative stock)", async () => {
    const p = await makeProduct({ name: "Soap" });
    await post({ date: "2026-12-01", type: "PURCHASE", lines: [{ productId: p.id, qty: "5", value: "50" }] });
    await expect(post({ date: "2026-12-02", type: "ADJUSTMENT_OUT", lines: [{ productId: p.id, qty: "-6" }] }))
      .rejects.toMatchObject({ code: "BUSINESS_RULE", message: expect.stringContaining("Not enough stock for Soap") });
    expect((await inv(p.id)).qtyOnHand.toString()).toBe("5"); // rolled back
    expect(await prisma.stockMovement.count({ where: { productId: p.id } })).toBe(1);
  });

  it("has no way to allow negative stock, and the database refuses it even for direct SQL", async () => {
    const p = await makeProduct();
    await post({ date: "2026-12-01", type: "PURCHASE", lines: [{ productId: p.id, qty: "1", value: "10" }] });
    // An unknown flag is ignored: the engine has no override
    await expect(post({ date: "2026-12-02", type: "ADJUSTMENT_OUT", ...({ allowNegative: true } as object), lines: [{ productId: p.id, qty: "-3" }] }))
      .rejects.toMatchObject({ details: { code: "INSUFFICIENT_STOCK", available: "1.000", required: "3.000" } });
    await expect(prisma.$executeRaw`UPDATE "inventory" SET "qtyOnHand" = -1 WHERE "productId" = ${p.id}`).rejects.toThrow(/inventory_qty_not_negative/);
    const m = await prisma.stockMovement.findFirstOrThrow({ where: { productId: p.id } });
    await expect(prisma.$executeRaw`INSERT INTO "stock_movements" ("id", "warehouseId", "productId", "movementDate", "type", "qty", "unitCost", "totalCost", "qtyAfter", "avgCostAfter", "sourceType", "sourceId", "createdById")
      VALUES ('neg-test', ${m.warehouseId}, ${p.id}, '2026-12-03', 'ADJUSTMENT_OUT', -2, 10, -20, -1, 10, 'TEST', 'neg', ${userId})`).rejects.toThrow(/stock_movements_qty_after_not_negative|DMS_/);
    expect((await inv(p.id)).qtyOnHand.toString()).toBe("1");
  });

  it("counts several lines of the same product in one document cumulatively", async () => {
    const p = await makeProduct();
    await post({ date: "2026-12-01", type: "PURCHASE", lines: [{ productId: p.id, qty: "2", value: "20" }] });
    await expect(post({ date: "2026-12-02", type: "ADJUSTMENT_OUT", lines: [{ productId: p.id, qty: "-2" }, { productId: p.id, qty: "-1" }] }))
      .rejects.toMatchObject({ code: "BUSINESS_RULE" });
  });

  it("rejects fractional quantities for whole units but accepts them for kg", async () => {
    const pcs = await makeProduct();
    const kg = await makeProduct({ kg: true });
    await expect(post({ date: "2026-12-01", type: "PURCHASE", lines: [{ productId: pcs.id, qty: "1.5", value: "15" }] }))
      .rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await post({ date: "2026-12-01", type: "PURCHASE", lines: [{ productId: kg.id, qty: "2.5", value: "250" }] });
    expect((await inv(kg.id)).avgCost.toFixed(4)).toBe("100.0000");
  });

  it("reverses a document exactly", async () => {
    const p = await makeProduct();
    await post({ date: "2026-12-01", type: "PURCHASE", sourceId: "A", lines: [{ productId: p.id, qty: "10", value: "1000" }] });
    await post({ date: "2026-12-02", type: "PURCHASE", sourceId: "B", lines: [{ productId: p.id, qty: "10", value: "1300" }] });
    await withTx(async (tx) => {
      const plan = await planStockReversal(tx, { sourceType: "TEST", sourceId: "B", date: "2026-12-03", userId, sourceTypeOfReversal: "TEST_REVERSAL" });
      expect(plan.totalValue.toFixed(2)).toBe("-1300.00");
      await applyStock(tx, plan, null);
    });
    const i = await inv(p.id);
    expect(i.qtyOnHand.toString()).toBe("10");
    expect(i.avgCost.toFixed(4)).toBe("100.0000");
  });

  it("keeps the Inventory account equal to the stock ledger", async () => {
    const a = await makeProduct();
    const b = await makeProduct();
    await post({ date: "2026-12-01", type: "PURCHASE", lines: [{ productId: a.id, qty: "7", value: "100" }, { productId: b.id, qty: "3", value: "55.55" }] });
    await post({ date: "2026-12-02", type: "ADJUSTMENT_OUT", lines: [{ productId: a.id, qty: "-2" }, { productId: b.id, qty: "-1" }] });
    const failed = (await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok);
    expect(failed).toEqual([]);
  });

  it("refuses a stock movement in a closed or missing financial year", async () => {
    const p = await makeProduct();
    await expect(post({ date: "2024-01-01", type: "PURCHASE", lines: [{ productId: p.id, qty: "1", value: "1" }] })).rejects.toBeTruthy();
  });
});
