import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createPurchase, postPurchase, reversePurchase } from "@/server/modules/purchases/service";
import { createPurchaseReturn, postPurchaseReturn } from "@/server/modules/purchases/returns";
import { createAdjustment, decideAdjustment, submitAdjustment } from "@/server/modules/stock/service";
import { updateSettings } from "@/server/modules/settings/service";
import { uploadImport } from "@/server/modules/imports/service";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, makeProduct, meta, superAdmin, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

/**
 * Owner's decision (15-12-2026): negative stock is impossible everywhere, for every user and every
 * stock document. There is no setting and no override; the database refuses it as well.
 */

let admin: AuthContext; // Super Admin: has every permission, still cannot bypass it
let maker: AuthContext;
let supplierId: string;
let soap: { id: string };
let rice: { id: string };

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  maker = (await userWithRole("DATA_ENTRY_OPERATOR")).auth;
  supplierId = (await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01711111111" } })).id;
  soap = await makeProduct({ name: "Soap" });
  rice = await makeProduct({ name: "Rice", kg: true });
});

let inv = 0;
const buy = async (productId: string, qty: string, rate = "100", date = "2026-12-01") => {
  const p = await createPurchase(admin, { date, supplierId, supplierInvoiceNo: `N-${++inv}`, items: [{ productId, qty, rate }] }, meta);
  await postPurchase(admin, p.id, {}, meta);
  return p;
};
const qty = async (productId: string) => (await prisma.inventory.findFirst({ where: { productId } }))?.qtyOnHand.toString() ?? "0";
const adjust = async (reason: string, items: { productId: string; qty: string; unitCost?: string }[], date = "2026-12-05") => {
  const a = await createAdjustment(maker, { date, reason, items }, meta);
  await submitAdjustment(maker, a.id, meta);
  return a;
};
const approve = (id: string) => decideAdjustment(admin, id, "APPROVED", null, meta);
const insufficient = { code: "BUSINESS_RULE", details: { code: "INSUFFICIENT_STOCK" } };
const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);

describe("negative stock is impossible", () => {
  it("has no setting: it cannot be switched on, and a value left in the database has no effect", async () => {
    await expect(updateSettings(admin, { "stock.allowNegative": true }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { fieldErrors: { "stock.allowNegative": ["Unknown setting"] } } });
    await prisma.systemSetting.create({ data: { key: "stock.allowNegative", value: true, group: "BUSINESS", updatedById: admin.user.id } });
    await buy(soap.id, "2");
    const a = await adjust("LOSS", [{ productId: soap.id, qty: "-3" }]);
    await expect(approve(a.id)).rejects.toMatchObject(insufficient);
    expect(await qty(soap.id)).toBe("2");
  });

  it.each(["DAMAGE", "EXPIRY", "LOSS", "PHYSICAL_COUNT", "CORRECTION", "OTHER"])("refuses a %s adjustment that removes more than is in stock, even when a Super Admin approves", async (reason) => {
    await buy(soap.id, "5");
    const a = await adjust(reason, [{ productId: soap.id, qty: "-6" }]);
    await expect(approve(a.id)).rejects.toMatchObject({ ...insufficient, message: "Not enough stock for Soap: available 5, required 6" });
    expect(await qty(soap.id)).toBe("5");
    expect((await prisma.stockAdjustment.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("DRAFT");
    expect(await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: a.id } })).toMatchObject({ status: "PENDING" });
  });

  it("allows an adjustment down to exactly zero, then refuses even 0.001 kg more", async () => {
    await buy(rice.id, "10.5", "80");
    await approve((await adjust("LOSS", [{ productId: rice.id, qty: "-10.5" }])).id);
    expect(await qty(rice.id)).toBe("0");
    const a = await adjust("LOSS", [{ productId: rice.id, qty: "-0.001" }], "2026-12-06");
    await expect(approve(a.id)).rejects.toMatchObject(insufficient);
    await ledgersOk();
  });

  it("refuses stock that never existed, repeated product lines, and a second adjustment that would cross zero", async () => {
    const none = await adjust("DAMAGE", [{ productId: soap.id, qty: "-1" }]);
    await expect(approve(none.id)).rejects.toMatchObject({ details: { available: "0.000" } });

    await buy(soap.id, "5");
    // One product per adjustment line (the engine also adds repeated lines together: stock-engine test)
    await expect(createAdjustment(maker, { date: "2026-12-05", reason: "DAMAGE", items: [{ productId: soap.id, qty: "-3" }, { productId: soap.id, qty: "-3" }] }, meta))
      .rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const first = await adjust("LOSS", [{ productId: soap.id, qty: "-4" }]);
    const second = await adjust("LOSS", [{ productId: soap.id, qty: "-2" }]);
    await approve(first.id);
    await expect(approve(second.id)).rejects.toMatchObject({ details: { available: "1.000", required: "2.000" } });
    expect(await qty(soap.id)).toBe("1");
  });

  it("refuses the whole adjustment when one product would go negative; the others are not posted", async () => {
    await buy(soap.id, "5");
    await buy(rice.id, "5", "80");
    const a = await adjust("PHYSICAL_COUNT", [{ productId: rice.id, qty: "-1" }, { productId: soap.id, qty: "-9" }]);
    await expect(approve(a.id)).rejects.toMatchObject(insufficient);
    expect(await qty(rice.id)).toBe("5");
    expect(await prisma.stockMovement.count({ where: { sourceId: a.id } })).toBe(0);
  });

  it("only one of two concurrent approvals can take the last units", async () => {
    await buy(soap.id, "10");
    const a = await adjust("LOSS", [{ productId: soap.id, qty: "-6" }]);
    const b = await adjust("DAMAGE", [{ productId: soap.id, qty: "-6" }]);
    const results = await Promise.allSettled([approve(a.id), approve(b.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await qty(soap.id)).toBe("4");
    await ledgersOk();
  });

  it("refuses a purchase return of stock that has already left", async () => {
    const p = await buy(soap.id, "10");
    await approve((await adjust("LOSS", [{ productId: soap.id, qty: "-8" }])).id);
    const item = await prisma.purchaseItem.findFirstOrThrow({ where: { purchaseId: p.id } });
    const r = await createPurchaseReturn(admin, { purchaseId: p.id, date: "2026-12-06", reason: "Damaged", items: [{ purchaseItemId: item.id, qty: "3" }] }, meta);
    await expect(postPurchaseReturn(admin, r.id, meta)).rejects.toMatchObject(insufficient);
    expect(await qty(soap.id)).toBe("2");
  });

  it("refuses to reverse a purchase whose stock has moved on (a reversal can never leave stock below zero)", async () => {
    const p = await buy(soap.id, "10");
    await approve((await adjust("LOSS", [{ productId: soap.id, qty: "-8" }])).id);
    await expect(reversePurchase(admin, p.id, { date: "2026-12-06", reason: "Entered twice" }, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });
    expect(await qty(soap.id)).toBe("2");
  });

  it("purchases and opening stock only add stock: negative quantities are refused at entry", async () => {
    await expect(createPurchase(admin, { date: "2026-12-01", supplierId, items: [{ productId: soap.id, qty: "-1", rate: "100" }] }, meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const code = (await prisma.product.findUniqueOrThrow({ where: { id: soap.id } })).code;
    const job = await uploadImport(admin, { type: "OPENING_STOCK", fileName: "o.csv", date: "2026-07-01", buf: Buffer.from(`Product Code,Quantity,Unit Cost\n${code},-5,10\n`) }, meta);
    expect(job).toMatchObject({ validRows: 0, errorRows: 1 });
  });
});
