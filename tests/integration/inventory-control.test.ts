/**
 * Inventory is a control account: its balance must always equal the stock ledger.
 *  - the posting engine refuses Inventory lines from any source that does not move stock;
 *  - the database refuses, at commit, any entry whose Inventory lines differ from its linked stock movements.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { postJournal } from "@/server/posting/journal";
import { applyStock, planStock } from "@/server/posting/stock";
import { valuationCheck } from "@/server/modules/stock/service";
import { freshDb, mainWarehouse, makeProduct, superAdmin } from "../helpers";

let userId: string;
let productId: string;
let warehouseId: string;

beforeEach(async () => {
  await freshDb();
  userId = (await superAdmin()).user.id;
  productId = (await makeProduct({ name: "Soap" })).id;
  warehouseId = (await mainWarehouse()).id;
});

const lines = (amount: string) => [{ account: { key: "INVENTORY" as const }, debit: amount }, { account: { key: "OPENING_EQUITY" as const }, credit: amount }];
const counts = async () => ({ entries: await prisma.journalEntry.count(), moves: await prisma.stockMovement.count() });

describe("Inventory control account", () => {
  it("refuses Inventory lines from vouchers, expenses, payments and other non-stock sources", async () => {
    for (const source of ["VOUCHER", "EXPENSE", "INCOME", "SUPPLIER_PAYMENT", "CUSTOMER_COLLECTION", "COMMISSION", "SR_SETTLEMENT"] as const) {
      await expect(withTx((tx) => postJournal(tx, { date: "2026-12-01", source, narration: "Manual stock write-up", userId, lines: lines("100") })))
        .rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("control account") });
    }
    expect(await counts()).toEqual({ entries: 0, moves: 0 });
  });

  it("refuses at commit an allowed source that moves Inventory without moving stock", async () => {
    await expect(withTx((tx) => postJournal(tx, { date: "2026-12-01", source: "OPENING_BALANCE", narration: "Opening stock without items", userId, lines: lines("100") })))
      .rejects.toThrow(/DMS_INVENTORY_WITHOUT_STOCK/);
    expect(await counts()).toEqual({ entries: 0, moves: 0 });
  });

  it("refuses at commit when the stock movements do not add up to the Inventory lines", async () => {
    await expect(withTx(async (tx) => {
      const plan = await planStock(tx, { warehouseId, date: "2026-12-01", type: "OPENING", sourceType: "TEST", sourceId: "t1", userId, lines: [{ productId, qty: "10", value: "90" }] });
      const je = await postJournal(tx, { date: "2026-12-01", source: "OPENING_BALANCE", narration: "Opening stock", userId, lines: lines("100") });
      await applyStock(tx, plan, je.id);
    })).rejects.toThrow(/DMS_INVENTORY_WITHOUT_STOCK/);
    expect(await counts()).toEqual({ entries: 0, moves: 0 });
  });

  it("refuses stock movements linked to an entry that does not move Inventory by the same value", async () => {
    await expect(withTx(async (tx) => {
      const plan = await planStock(tx, { warehouseId, date: "2026-12-01", type: "OPENING", sourceType: "TEST", sourceId: "t2", userId, lines: [{ productId, qty: "10", value: "100" }] });
      const je = await postJournal(tx, { date: "2026-12-01", source: "OPENING_BALANCE", narration: "Wrong account", userId, lines: [{ account: { key: "STOCK_LOSS" }, debit: "100" }, { account: { key: "OPENING_EQUITY" }, credit: "100" }] });
      await applyStock(tx, plan, je.id);
    })).rejects.toThrow(/DMS_INVENTORY_WITHOUT_STOCK/);
    expect(await counts()).toEqual({ entries: 0, moves: 0 });
  });

  it("accepts an entry whose Inventory lines equal its stock movements", async () => {
    await withTx(async (tx) => {
      const plan = await planStock(tx, { warehouseId, date: "2026-12-01", type: "OPENING", sourceType: "TEST", sourceId: "t3", userId, lines: [{ productId, qty: "10", value: "100" }] });
      const je = await postJournal(tx, { date: "2026-12-01", source: "OPENING_BALANCE", narration: "Opening stock", userId, lines: lines("100") });
      await applyStock(tx, plan, je.id);
    });
    expect(await valuationCheck()).toMatchObject({ stockLedger: "100.00", generalLedger: "100.00", matches: true });
  });
});
