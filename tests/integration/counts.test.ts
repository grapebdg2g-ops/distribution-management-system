import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createCount, deleteCount, getCount, refreshCount, submitCount, updateCount } from "@/server/modules/stock/counts";
import { decideAdjustment, deleteAdjustment, updateAdjustment } from "@/server/modules/stock/service";
import { decide } from "@/server/modules/approvals/decide";
import { createCustomer } from "@/server/modules/customers/service";
import { createSale, postSale } from "@/server/modules/sales/service";
import { runChecks } from "../../scripts/verify-ledgers";
import { POST as submitRoute } from "@/app/api/v1/stock-counts/[id]/submit/route";
import { freshDb, makeProduct, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithRole } from "../helpers";
import { call } from "../http";
import type { AuthContext } from "@/server/auth/session";

let admin: AuthContext;
let counter: Awaited<ReturnType<typeof userWithRole>>;
let manager: AuthContext;
let soap: { id: string };
let rice: { id: string };

const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
const code = (e: unknown) => (e as { details?: { code?: string } }).details?.code;
const qty = async (productId: string) => (await prisma.inventory.findFirstOrThrow({ where: { productId } })).qtyOnHand.toString();
const counted = (pairs: [string, string][]) => ({ note: "Shelf count", items: pairs.map(([productId, countedQty]) => ({ productId, countedQty })) });

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  counter = await userWithRole("DATA_ENTRY_OPERATOR");
  manager = (await userWithRole("MANAGER")).auth;
  soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "100", minStock: "19" });
  rice = await makeSellable({ name: "Rice", wholesale: "50", retail: "50", kg: true });
  await receiveStock(soap.id, "20", "80");
  await receiveStock(rice.id, "50", "40");
});

describe("stock counts (plan §1.8)", () => {
  it("snapshot → counted → differences post as a physical-count adjustment approved by another user", async () => {
    const c = await createCount(counter.auth, { date: TODAY }, meta);
    const sheet = await getCount(c.id);
    expect(sheet.items.map((i) => [i.product.name, i.systemQty.toString(), i.countedQty.toString()])).toEqual([["Rice", "50", "50"], ["Soap", "20", "20"]]);
    await updateCount(counter.auth, c.id, counted([[soap.id, "18"], [rice.id, "52.5"]]), meta);
    await expect(updateCount(counter.auth, c.id, counted([[soap.id, "18.5"]]), meta)).rejects.toThrow(/whole/);
    const r = await submitCount(counter.auth, c.id, {}, meta);
    expect(r.status).toBe("PENDING_APPROVAL");
    const adj = await prisma.stockAdjustment.findUniqueOrThrow({ where: { id: r.adjustmentId! }, include: { items: { orderBy: { qty: "asc" } } } });
    expect(adj.reason).toBe("PHYSICAL_COUNT");
    expect(adj.items.map((i) => [i.qty.toString(), i.unitCost?.toString() ?? null])).toEqual([["-2", null], ["2.5", "40"]]);
    expect(await qty(soap.id)).toBe("20"); // nothing posts before approval

    // locked while waiting; the adjustment can only be changed through the count
    await expect(updateCount(counter.auth, c.id, counted([[soap.id, "17"]]), meta)).rejects.toSatisfy((e) => code(e) === "COUNT_PENDING_APPROVAL");
    await expect(deleteAdjustment(admin, adj.id, meta)).rejects.toSatisfy((e) => code(e) === "ADJUSTMENT_FROM_COUNT");
    await expect(updateAdjustment(admin, adj.id, { date: TODAY, reason: "LOSS", items: [{ productId: soap.id, qty: "-1" }] }, meta)).rejects.toSatisfy((e) => code(e) === "ADJUSTMENT_FROM_COUNT");

    // maker ≠ checker; approvals:APPROVE alone is not enough for a count
    await expect(decideAdjustment(counter.auth, adj.id, "APPROVED", null, meta)).rejects.toThrow();
    const accountant = (await userWithRole("ACCOUNTANT")).auth;
    await expect(decideAdjustment(accountant, adj.id, "APPROVED", null, meta)).rejects.toThrow(/stock approve permission/);
    const req = await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: adj.id, status: "PENDING" } });
    await expect(decide(accountant, req.id, "APPROVED", null, meta)).rejects.toThrow(/stock approve permission/); // the Approvals screen path too
    await decide(manager, req.id, "APPROVED", "Checked", meta);

    const done = await getCount(c.id);
    expect([done.status, done.countNo, done.approvedById]).toEqual(["POSTED", "CNT-2627-000001", manager.user.id]);
    expect([await qty(soap.id), await qty(rice.id)]).toEqual(["18", "52.5"]);
    const mv = await prisma.stockMovement.findMany({ where: { sourceType: "STOCK_ADJUSTMENT", sourceId: adj.id }, orderBy: { qty: "asc" } });
    expect(mv.map((m) => [m.type, m.totalCost.toString()])).toEqual([["COUNT_LOSS", "-160"], ["COUNT_GAIN", "100"]]);
    // soap fell from 20 to 18, at or below its minimum of 19: in-app low-stock notification
    expect(await prisma.notification.count({ where: { type: "LOW_STOCK", title: "Low stock: Soap" } })).toBeGreaterThan(0);
    expect(await prisma.auditLog.count({ where: { entity: "StockCount", entityId: c.id, action: { in: ["CREATE", "UPDATE", "SUBMIT", "APPROVE"] } } })).toBe(4);
    await expect(updateCount(counter.auth, c.id, counted([[soap.id, "1"]]), meta)).rejects.toThrow(/already posted/);
    await expect(deleteCount(admin, c.id, meta)).rejects.toThrow(/never deleted/);
    await ledgersOk();
  });

  it("a rejected count can be corrected and submitted again; the earlier adjustment draft is withdrawn", async () => {
    const c = await createCount(counter.auth, { date: TODAY, productIds: [soap.id] }, meta);
    await updateCount(counter.auth, c.id, counted([[soap.id, "15"]]), meta);
    const first = await submitCount(counter.auth, c.id, {}, meta);
    await decideAdjustment(manager, first.adjustmentId!, "REJECTED", "Recount the back shelf", meta);
    await updateCount(counter.auth, c.id, counted([[soap.id, "19"]]), meta);
    expect(await prisma.stockAdjustment.findUnique({ where: { id: first.adjustmentId! } })).toBeNull();
    const second = await submitCount(counter.auth, c.id, {}, meta);
    await decideAdjustment(manager, second.adjustmentId!, "APPROVED", null, meta);
    expect(await qty(soap.id)).toBe("19");
    await ledgersOk();
  });

  it("no differences: closed and numbered without an adjustment; nothing changes", async () => {
    const before = await prisma.journalEntry.count();
    const c = await createCount(counter.auth, { date: TODAY }, meta);
    const r = await submitCount(counter.auth, c.id, {}, meta);
    expect([r.status, r.adjustmentId]).toEqual(["POSTED", null]);
    expect((await getCount(c.id)).countNo).toBe("CNT-2627-000001");
    expect([await prisma.journalEntry.count(), await prisma.stockAdjustment.count()]).toEqual([before, 0]);
  });

  it("Option A: a count dated before a later stock movement is refused; re-dating to today works; stale snapshots are flagged and can be refreshed", async () => {
    const c = await createCount(counter.auth, { date: "2026-12-05", productIds: [soap.id] }, meta);
    await receiveStock(soap.id, "5", "80", "2026-12-10");
    expect((await getCount(c.id)).items[0].movedSinceSnapshot).toBe(true);
    await updateCount(counter.auth, c.id, counted([[soap.id, "24"]]), meta);
    await expect(submitCount(counter.auth, c.id, {}, meta)).rejects.toSatisfy((e) => code(e) === "BACKDATED_STOCK_REJECTED");
    await refreshCount(counter.auth, c.id, meta); // system qty now 25; counted 24 stays
    const fresh = await getCount(c.id);
    expect([fresh.items[0].systemQty.toString(), fresh.items[0].countedQty.toString(), fresh.items[0].movedSinceSnapshot]).toEqual(["25", "24", false]);
    const r = await submitCount(counter.auth, c.id, { useTodayDate: true }, meta);
    await decideAdjustment(manager, r.adjustmentId!, "APPROVED", null, meta);
    expect(await qty(soap.id)).toBe("24");
    await ledgersOk();
  });

  it("no negative stock: stock sold while the count waited makes approval fail", async () => {
    const c = await createCount(counter.auth, { date: TODAY, productIds: [soap.id] }, meta);
    await updateCount(counter.auth, c.id, counted([[soap.id, "2"]]), meta); // −18
    const r = await submitCount(counter.auth, c.id, {}, meta);
    const dealer = await createCustomer(admin, { name: "Karim Traders", mobile: "01812345678", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "50000" }, meta);
    const s = await createSale(admin, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "5" }] }, meta);
    await postSale(admin, s.id, {}, meta);
    await expect(decideAdjustment(manager, r.adjustmentId!, "APPROVED", null, meta)).rejects.toSatisfy((e) => code(e) === "INSUFFICIENT_STOCK");
    expect(await qty(soap.id)).toBe("15");
    expect((await getCount(c.id)).status).toBe("DRAFT");
  });

  it("a gain with no average cost is refused; the API needs stock:CREATE and an idempotency key", async () => {
    const fresh = await makeProduct({ name: "New Item" });
    const c = await createCount(counter.auth, { date: TODAY, productIds: [fresh.id] }, meta);
    await updateCount(counter.auth, c.id, counted([[fresh.id, "3"]]), meta);
    await expect(submitCount(counter.auth, c.id, {}, meta)).rejects.toSatisfy((e) => code(e) === "COUNT_GAIN_NO_COST");
    const sr = await userWithRole("SALES_REPRESENTATIVE");
    expect((await call(submitRoute, `/api/v1/stock-counts/${c.id}/submit`, sr, { method: "POST", params: { id: c.id }, body: {}, idempotencyKey: "count-submit-1" })).status).toBe(403);
    expect((await call(submitRoute, `/api/v1/stock-counts/${c.id}/submit`, counter, { method: "POST", params: { id: c.id }, body: {} })).status).toBe(422);
  });
});
