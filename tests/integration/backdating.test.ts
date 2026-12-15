import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createPurchase, postPurchase, getPurchase } from "@/server/modules/purchases/service";
import { createPurchaseReturn, postPurchaseReturn } from "@/server/modules/purchases/returns";
import { createAdjustment, decideAdjustment, listStock, submitAdjustment } from "@/server/modules/stock/service";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, makeProduct, meta, superAdmin, userWithRole } from "../helpers";
import { dbDateToISO, todayISO } from "@/lib/dates";
import type { AuthContext } from "@/server/auth/session";

/**
 * Option A (approved 15-12-2026): a stock document dated before a later movement of one of its
 * products is refused and the refusal is audited; it can be entered with today's date instead.
 */

let admin: AuthContext;
let maker: AuthContext;
let checker: AuthContext;
let supplierId: string;
let soap: { id: string };
let rice: { id: string };

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  maker = (await userWithRole("DATA_ENTRY_OPERATOR")).auth;
  checker = (await userWithRole("ADMIN")).auth;
  supplierId = (await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01711111111" } })).id;
  soap = await makeProduct({ name: "Soap" });
  rice = await makeProduct({ name: "Rice" });
});

const buy = async (date: string, productId: string, qty: string, rate: string, invoice: string) => {
  const p = await createPurchase(admin, { date, supplierId, supplierInvoiceNo: invoice, items: [{ productId, qty, rate }] }, meta);
  return p;
};
const post = async (id: string, body: Record<string, unknown> = {}) => postPurchase(admin, id, body, meta);
const adjustAndApprove = async (date: string, productId: string, qty: string, reason = "LOSS") => {
  const a = await createAdjustment(maker, { date, reason, items: [{ productId, qty }] }, meta);
  await submitAdjustment(maker, a.id, meta);
  return decideAdjustment(checker, a.id, "APPROVED", null, meta);
};
const rejections = (entityId: string) => prisma.auditLog.findMany({ where: { entityId, action: "REJECT_BACKDATED" } });
const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
const inv = (productId: string) => prisma.inventory.findFirstOrThrow({ where: { productId } });

describe("back-dated stock documents are refused (Option A)", () => {
  it("refuses a purchase dated before a later movement, audits the reason, and posts it with today's date on request", async () => {
    await post((await buy("2026-12-10", soap.id, "10", "100", "A-1")).id);
    const old = await buy("2026-12-05", soap.id, "10", "130", "A-2");

    await expect(post(old.id)).rejects.toMatchObject({
      code: "BUSINESS_RULE",
      details: { code: "BACKDATED_STOCK_REJECTED", date: "2026-12-05", today: todayISO(), products: [{ productId: soap.id, name: "Soap", latest: "2026-12-10" }] },
    });
    // Nothing posted, nothing requested
    expect((await getPurchase(old.id)).status).toBe("DRAFT");
    expect(await prisma.stockMovement.count({ where: { sourceId: old.id } })).toBe(0);
    expect(await prisma.journalEntry.count({ where: { sourceId: old.id } })).toBe(0);
    expect(await prisma.approvalRequest.count({ where: { entityId: old.id } })).toBe(0);
    // The refusal is audited with its reason, even though the posting was rolled back
    const [log] = await rejections(old.id);
    expect(log).toMatchObject({ entity: "Purchase", userId: admin.user.id });
    expect((log.after as { reason: string }).reason).toMatch(/dated 05-12-2026.*Soap \(last movement 10-12-2026\).*today's date/);

    // An Admin is refused too: approval cannot make a back-dated document post
    await expect(postPurchase(checker, old.id, {}, meta)).rejects.toMatchObject({ details: { code: "BACKDATED_STOCK_REJECTED" } });
    expect(await rejections(old.id)).toHaveLength(2);

    // Entered with today's date instead
    const res = await post(old.id, { useTodayDate: true });
    expect(res.status).toBe("POSTED");
    const posted = await prisma.purchase.findUniqueOrThrow({ where: { id: old.id } });
    expect(dbDateToISO(posted.date)).toBe(todayISO());
    const mv = await prisma.stockMovement.findFirstOrThrow({ where: { sourceId: old.id } });
    expect(dbDateToISO(mv.movementDate)).toBe(todayISO());
    const postLog = await prisma.auditLog.findFirstOrThrow({ where: { entityId: old.id, action: "POST" } });
    expect(postLog.after).toMatchObject({ date: todayISO(), dateChangedFrom: "2026-12-05" });
    await ledgersOk();
  });

  it("allows past dates that disturb nothing: nothing moved after them, the same day, or other products", async () => {
    await post((await buy("2026-12-10", soap.id, "10", "100", "B-1")).id);
    // Same day as Soap's latest movement
    expect((await post((await buy("2026-12-10", soap.id, "2", "100", "B-2")).id)).status).toBe("POSTED");
    // Earlier date, but only Rice, which has not moved after it
    expect((await post((await buy("2026-12-01", rice.id, "5", "80", "B-3")).id)).status).toBe("POSTED");
    // A past date after every movement needs no approval
    expect((await post((await buy("2026-12-12", soap.id, "1", "100", "B-4")).id)).status).toBe("POSTED");
    expect(await prisma.auditLog.count({ where: { action: "REJECT_BACKDATED" } })).toBe(0);
    await ledgersOk();
  });

  it("refuses the whole document when any one of its products has moved later", async () => {
    await post((await buy("2026-12-10", rice.id, "5", "80", "C-1")).id);
    const mixed = await createPurchase(admin, {
      date: "2026-12-05", supplierId, supplierInvoiceNo: "C-2", items: [{ productId: soap.id, qty: "1", rate: "100" }, { productId: rice.id, qty: "1", rate: "80" }],
    }, meta);
    await expect(post(mixed.id)).rejects.toMatchObject({ details: { products: [{ name: "Rice" }] } });
    expect(await prisma.stockMovement.count({ where: { productId: soap.id } })).toBe(0);
  });

  it("keeps weighted average cost exact: the measured mis-costing can no longer happen", async () => {
    await post((await buy("2026-12-01", soap.id, "10", "100", "D-1")).id);
    await adjustAndApprove("2026-12-10", soap.id, "-5"); // issued at 100 = 500
    const late = await buy("2026-12-05", soap.id, "10", "130", "D-2");
    await expect(post(late.id)).rejects.toMatchObject({ details: { code: "BACKDATED_STOCK_REJECTED" } });
    await post(late.id, { useTodayDate: true });

    // In date order: 10 @100, −5 @100, +10 @130 → 15 units worth 1,800, average 120, and the loss stays 500 (correct for that order).
    const i = await inv(soap.id);
    expect(i.qtyOnHand.toString()).toBe("15");
    expect(i.avgCost.toFixed(4)).toBe("120.0000");
    const loss = await prisma.stockMovement.findFirstOrThrow({ where: { productId: soap.id, type: "ADJUSTMENT_OUT" } });
    expect(loss.totalCost.toFixed(2)).toBe("-500.00");
    // Every movement is dated on or after the one posted before it, so the stock card reads correctly in date order.
    const mvs = await prisma.stockMovement.findMany({ where: { productId: soap.id }, orderBy: { createdAt: "asc" } });
    for (let k = 1; k < mvs.length; k++) expect(mvs[k].movementDate >= mvs[k - 1].movementDate).toBe(true);
    await ledgersOk();
  });

  it("never lets stock go negative on a past date", async () => {
    await post((await buy("2026-12-01", soap.id, "10", "100", "E-1")).id);
    // Before any stock existed
    const a = await createAdjustment(maker, { date: "2026-11-30", reason: "LOSS", items: [{ productId: soap.id, qty: "-3" }] }, meta);
    await expect(submitAdjustment(maker, a.id, meta)).rejects.toMatchObject({ details: { code: "BACKDATED_STOCK_REJECTED" } });
    const asOf = await listStock({ page: 1, pageSize: 20, dir: "asc", asOf: "2026-11-30" } as never);
    expect(asOf.totals).toMatchObject({ value: "0.00" });
    // On or after the latest movement, the usual check covers today and every later date
    const b = await createAdjustment(maker, { date: "2026-12-02", reason: "LOSS", items: [{ productId: soap.id, qty: "-11" }] }, meta);
    await submitAdjustment(maker, b.id, meta);
    await expect(decideAdjustment(checker, b.id, "APPROVED", null, meta)).rejects.toMatchObject({ details: { code: "INSUFFICIENT_STOCK" } });
    expect((await inv(soap.id)).qtyOnHand.toString()).toBe("10");
  });

  it("refuses a back-dated purchase return and posts it with today's date on request", async () => {
    const p = await buy("2026-12-01", soap.id, "10", "100", "F-1");
    await post(p.id);
    await adjustAndApprove("2026-12-10", soap.id, "-1");
    const item = await prisma.purchaseItem.findFirstOrThrow({ where: { purchaseId: p.id } });
    const r = await createPurchaseReturn(admin, { purchaseId: p.id, date: "2026-12-05", reason: "Damaged in transit", items: [{ purchaseItemId: item.id, qty: "2" }] }, meta);
    await expect(postPurchaseReturn(admin, r.id, meta)).rejects.toMatchObject({ details: { code: "BACKDATED_STOCK_REJECTED" } });
    expect(await rejections(r.id)).toHaveLength(1);
    expect((await prisma.purchaseReturn.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("DRAFT");
    const res = await postPurchaseReturn(admin, r.id, meta, { useTodayDate: true });
    expect(res.status).toBe("POSTED");
    expect(dbDateToISO((await prisma.purchaseReturn.findUniqueOrThrow({ where: { id: r.id } })).date)).toBe(todayISO());
    await ledgersOk();
  });

  it("refuses a back-dated adjustment at submission; re-dating to today submits it", async () => {
    await post((await buy("2026-12-10", soap.id, "10", "100", "G-1")).id);
    const a = await createAdjustment(maker, { date: "2026-12-05", reason: "DAMAGE", items: [{ productId: soap.id, qty: "-1" }] }, meta);
    await expect(submitAdjustment(maker, a.id, meta)).rejects.toMatchObject({ details: { code: "BACKDATED_STOCK_REJECTED" } });
    expect(await rejections(a.id)).toHaveLength(1);
    expect(await prisma.approvalRequest.count({ where: { entityId: a.id } })).toBe(0);

    const res = await submitAdjustment(maker, a.id, meta, { useTodayDate: true });
    expect(res.status).toBe("PENDING_APPROVAL");
    expect(dbDateToISO((await prisma.stockAdjustment.findUniqueOrThrow({ where: { id: a.id } })).date)).toBe(todayISO());
    expect(await prisma.auditLog.count({ where: { entityId: a.id, action: "UPDATE" } })).toBe(1);
    expect((await decideAdjustment(checker, a.id, "APPROVED", null, meta)).status).toBe("POSTED");
    await ledgersOk();
  });

  it("refuses approval when stock moved after the adjustment's date while it waited", async () => {
    await post((await buy("2026-12-01", soap.id, "10", "100", "H-1")).id);
    const a = await createAdjustment(maker, { date: "2026-12-05", reason: "DAMAGE", items: [{ productId: soap.id, qty: "-1" }] }, meta);
    await submitAdjustment(maker, a.id, meta);
    await post((await buy("2026-12-08", soap.id, "5", "110", "H-2")).id);
    await expect(decideAdjustment(checker, a.id, "APPROVED", null, meta)).rejects.toMatchObject({ details: { code: "BACKDATED_STOCK_REJECTED" } });
    expect(await rejections(a.id)).toHaveLength(1);
    expect((await prisma.stockAdjustment.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("DRAFT");
    expect(await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: a.id } })).toMatchObject({ status: "PENDING" });
    // The checker can still reject it, so the maker re-enters it with today's date.
    expect((await decideAdjustment(checker, a.id, "REJECTED", "Stock moved since; enter it with today's date", meta)).status).toBe("REJECTED");
  });

  it("is refused by the stock engine itself, so no caller can bypass it", async () => {
    await post((await buy("2026-12-10", soap.id, "10", "100", "I-1")).id);
    const { withTx } = await import("@/server/db");
    const { planStock } = await import("@/server/posting/stock");
    const wh = await prisma.warehouse.findFirstOrThrow({ where: { isDefault: true } });
    await expect(withTx((tx) => planStock(tx, {
      warehouseId: wh.id, date: "2026-12-09", type: "ADJUSTMENT_IN", sourceType: "TEST", sourceId: "x", userId: admin.user.id,
      lines: [{ productId: soap.id, qty: "1", value: "100" }],
    }))).rejects.toMatchObject({ details: { code: "BACKDATED_STOCK_REJECTED" } });
  });
});
