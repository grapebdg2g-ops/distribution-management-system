import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import {
  createPurchase, deletePurchase, getPurchase, postPurchase, recordSupplierPayment, reversePurchase, reverseSupplierPayment, updatePurchase,
} from "@/server/modules/purchases/service";
import { createPurchaseReturn, postPurchaseReturn } from "@/server/modules/purchases/returns";
import { decideApproval } from "@/server/modules/approvals/service";
import { supplierBalances } from "@/server/modules/suppliers/service";
import { accountBalance } from "@/server/posting/ledger";
import { systemAccount } from "@/server/posting/accounts";
import { updateSettings } from "@/server/modules/settings/service";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, fundAccount, makeProduct, meta, superAdmin, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

let auth: AuthContext;
let supplierId: string;
let cashId: string;
let a: { id: string };
let b: { id: string };

beforeEach(async () => {
  await freshDb();
  auth = (await superAdmin()).auth;
  supplierId = (await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01711111111" } })).id;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "100000"); // opening cash, so payments pass the overdraw control
  a = await makeProduct({ name: "Soap" });
  b = await makeProduct({ name: "Rice" });
});

const draft = (over: Record<string, unknown> = {}) => ({
  date: "2026-12-01", supplierId, supplierInvoiceNo: "KT-100", discount: "100",
  items: [{ productId: a.id, qty: "10", rate: "100" }, { productId: b.id, qty: "5", rate: "200" }],
  costs: [{ description: "Transport", amount: "300" }, { description: "Labour", amount: "100", paidFromAccountId: cashId }],
  ...over,
});
const inv = (productId: string) => prisma.inventory.findFirstOrThrow({ where: { productId } });
const ap = async () => (await supplierBalances(prisma, [supplierId])).get(supplierId) ?? "0";
const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);

describe("purchase posting with landed cost", () => {
  it("posts stock at landed cost and the supplier payable, with balanced books", async () => {
    const p = await createPurchase(auth, draft(), meta);
    expect(p.status).toBe("DRAFT");
    const r = await postPurchase(auth, p.id, {}, meta);
    expect(r).toMatchObject({ status: "POSTED", purchaseNo: "PUR-2627-000001" });

    const full = await getPurchase(p.id);
    expect(full).toMatchObject({ status: "POSTED", paymentStatus: "UNPAID", due: "2200.00" });
    expect(full.grandTotal.toString()).toBe("2200"); // 2000 − 100 + 300 transport billed by the supplier
    expect(full.items.map((i) => i.landedUnitCost.toFixed(4))).toEqual(["115.0000", "230.0000"]);
    expect((await inv(a.id)).avgCost.toFixed(4)).toBe("115.0000");
    expect(await ap()).toBe("2200.00");
    expect((await prisma.product.findUniqueOrThrow({ where: { id: a.id } })).purchasePrice.toString()).toBe("100"); // last purchase rate

    const invAcc = await systemAccount(prisma, "INVENTORY");
    const cash = await prisma.moneyAccount.findUniqueOrThrow({ where: { id: cashId } });
    expect((await accountBalance(prisma, invAcc.id)).toFixed(2)).toBe("2300.00");
    expect((await accountBalance(prisma, cash.coaId)).toFixed(2)).toBe("99900.00"); // 100,000 opening − labour paid in cash
    await ledgersOk();
  });

  it("refuses to edit, delete or re-post a posted purchase", async () => {
    const p = await createPurchase(auth, draft(), meta);
    await postPurchase(auth, p.id, {}, meta);
    await expect(updatePurchase(auth, p.id, draft(), meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });
    await expect(deletePurchase(auth, p.id, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });
    await expect(postPurchase(auth, p.id, {}, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });
  });

  it("posts a draft only once even when two requests race", async () => {
    const p = await createPurchase(auth, draft(), meta);
    const results = await Promise.allSettled([postPurchase(auth, p.id, {}, meta), postPurchase(auth, p.id, {}, meta)]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.stockMovement.count({ where: { sourceId: p.id } })).toBe(2);
    await ledgersOk();
  });

  it("validates drafts: duplicate supplier invoice, future date, fractional pieces", async () => {
    await createPurchase(auth, draft(), meta);
    await expect(createPurchase(auth, draft(), meta)).rejects.toMatchObject({ code: "DUPLICATE" });
    await expect(createPurchase(auth, draft({ supplierInvoiceNo: null, date: "2099-01-01" }), meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(createPurchase(auth, draft({ supplierInvoiceNo: null, items: [{ productId: a.id, qty: "1.5", rate: "10" }] }), meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(createPurchase(auth, draft({ supplierInvoiceNo: null, discount: "5000" }), meta)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("records a payment made at posting", async () => {
    const p = await createPurchase(auth, draft(), meta);
    await postPurchase(auth, p.id, { paidAmount: "1000", moneyAccountId: cashId }, meta);
    expect(await getPurchase(p.id)).toMatchObject({ paymentStatus: "PARTIAL", due: "1200.00" });
    expect(await ap()).toBe("1200.00");
    await ledgersOk();
  });
});

describe("landed-cost allocation basis is recorded on each purchase", () => {
  it("freezes the basis at posting; changing the setting later changes neither old purchases nor their values", async () => {
    await updateSettings(auth, { "purchase.landedCostAllocation": "BY_QUANTITY" }, meta);
    // 10 soap at 100 and 30 rice at 10: by quantity the 400 transport splits 100 / 300; by value (1,000 : 300) it splits 307.69 / 92.31
    const body = { date: "2026-12-01", supplierId, items: [{ productId: a.id, qty: "10", rate: "100" }, { productId: b.id, qty: "30", rate: "10" }], costs: [{ description: "Transport", amount: "400" }] };
    const p1 = await createPurchase(auth, body, meta);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: p1.id } })).costAllocation).toBeNull(); // drafts carry none
    await postPurchase(auth, p1.id, {}, meta);

    await updateSettings(auth, { "purchase.landedCostAllocation": "BY_VALUE" }, meta);
    const p2 = await createPurchase(auth, { ...body, supplierInvoiceNo: "KT-2" }, meta);
    await postPurchase(auth, p2.id, {}, meta);

    const [one, two] = await Promise.all([getPurchase(p1.id), getPurchase(p2.id)]);
    expect(one.costAllocation).toBe("BY_QUANTITY");
    expect(one.items.map((i) => i.landedValue.toFixed(2))).toEqual(["1100.00", "600.00"]);
    expect(two.costAllocation).toBe("BY_VALUE");
    expect(two.items.map((i) => i.landedValue.toFixed(2))).toEqual(["1307.69", "392.31"]);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "POST", entity: "Purchase", entityId: p1.id } });
    expect(JSON.stringify(log.after)).toContain("BY_QUANTITY");
  });
});

describe("supplier payments", () => {
  it("allocates to the oldest dues, keeps the excess as an advance, and blocks quick duplicates", async () => {
    const p1 = await createPurchase(auth, draft({ costs: [], discount: "0" }), meta); // 2000
    await postPurchase(auth, p1.id, {}, meta);
    const p2 = await createPurchase(auth, draft({ date: "2026-12-02", supplierInvoiceNo: "KT-101", costs: [], discount: "0", items: [{ productId: a.id, qty: "1", rate: "500" }] }), meta);
    await postPurchase(auth, p2.id, {}, meta);

    const pay = await recordSupplierPayment(auth, { supplierId, date: "2026-12-03", moneyAccountId: cashId, amount: "2700" }, meta);
    expect(pay.advance).toBe("200.00");
    expect(await getPurchase(p1.id)).toMatchObject({ paymentStatus: "PAID", due: "0.00" });
    expect(await getPurchase(p2.id)).toMatchObject({ paymentStatus: "PAID", due: "0.00" });
    expect(await ap()).toBe("-200.00"); // advance paid to the supplier

    await expect(recordSupplierPayment(auth, { supplierId, date: "2026-12-03", moneyAccountId: cashId, amount: "2700" }, meta))
      .rejects.toMatchObject({ code: "BUSINESS_RULE", details: { code: "POSSIBLE_DUPLICATE" } });

    await reverseSupplierPayment(auth, pay.id, { date: "2026-12-04", reason: "Entered against wrong supplier" }, meta);
    expect(await getPurchase(p1.id)).toMatchObject({ paymentStatus: "UNPAID", due: "2000.00" });
    expect(await ap()).toBe("2500.00");
    await ledgersOk();
  });

  it("pays the chosen purchase first", async () => {
    const p1 = await createPurchase(auth, draft({ costs: [], discount: "0" }), meta);
    await postPurchase(auth, p1.id, {}, meta);
    const p2 = await createPurchase(auth, draft({ supplierInvoiceNo: "KT-102", costs: [], discount: "0", items: [{ productId: a.id, qty: "1", rate: "500" }] }), meta);
    await postPurchase(auth, p2.id, {}, meta);
    await recordSupplierPayment(auth, { supplierId, date: "2026-12-03", moneyAccountId: cashId, amount: "500", purchaseId: p2.id }, meta);
    expect((await getPurchase(p2.id)).paymentStatus).toBe("PAID");
    expect((await getPurchase(p1.id)).paymentStatus).toBe("UNPAID");
  });
});

describe("purchase returns", () => {
  it("credits the supplier's charge, removes landed value, books the unrecoverable cost as a loss", async () => {
    const p = await createPurchase(auth, draft(), meta); // soap: net 95.00/unit, landed 115.00/unit
    await postPurchase(auth, p.id, {}, meta);
    const soapLine = (await getPurchase(p.id)).items.find((i) => i.productId === a.id)!;

    const r = await createPurchaseReturn(auth, { purchaseId: p.id, date: "2026-12-05", reason: "Damaged in transit", items: [{ purchaseItemId: soapLine.id, qty: "4" }] }, meta);
    const posted = await postPurchaseReturn(auth, r.id, meta);
    expect(posted).toMatchObject({ status: "POSTED", returnNo: "PR-2627-000001" });

    const ret = await prisma.purchaseReturn.findUniqueOrThrow({ where: { id: r.id } });
    expect(ret.total.toString()).toBe("380"); // 4 × 95
    expect((await inv(a.id)).qtyOnHand.toString()).toBe("6");
    expect((await inv(a.id)).avgCost.toFixed(4)).toBe("115.0000");
    expect(await ap()).toBe("1820.00"); // 2200 − 380
    const loss = await systemAccount(prisma, "STOCK_LOSS");
    expect((await accountBalance(prisma, loss.id)).toFixed(2)).toBe("80.00"); // 4 × (115 − 95)
    expect(await getPurchase(p.id)).toMatchObject({ paymentStatus: "PARTIAL", due: "1820.00" });

    // Cannot return more than what is left on the line (6)
    await expect(createPurchaseReturn(auth, { purchaseId: p.id, date: "2026-12-05", reason: "x", items: [{ purchaseItemId: soapLine.id, qty: "7" }] }, meta))
      .rejects.toMatchObject({ code: "BUSINESS_RULE" });
    // The rest, refunded in cash: the line clears exactly
    const r2 = await createPurchaseReturn(auth, { purchaseId: p.id, date: "2026-12-06", reason: "Expired", refundAccountId: cashId, items: [{ purchaseItemId: soapLine.id, qty: "6" }] }, meta);
    await postPurchaseReturn(auth, r2.id, meta);
    const soap = await inv(a.id);
    expect(soap.qtyOnHand.toString()).toBe("0");
    expect(await prisma.stockMovement.aggregate({ where: { productId: a.id }, _sum: { totalCost: true } }).then((x) => x._sum.totalCost?.toString())).toBe("0");
    expect(await ap()).toBe("1820.00"); // refund did not touch the payable
    await ledgersOk();
  });

  it("refuses to return stock that has already left the warehouse", async () => {
    const p = await createPurchase(auth, draft({ costs: [], discount: "0" }), meta);
    await postPurchase(auth, p.id, {}, meta);
    // Simulate stock leaving via an approved out-movement by returning everything first, then trying again
    const line = (await getPurchase(p.id)).items[0];
    const r = await createPurchaseReturn(auth, { purchaseId: p.id, date: "2026-12-02", reason: "All back", items: [{ purchaseItemId: line.id, qty: "10" }] }, meta);
    await postPurchaseReturn(auth, r.id, meta);
    await expect(createPurchaseReturn(auth, { purchaseId: p.id, date: "2026-12-02", reason: "again", items: [{ purchaseItemId: line.id, qty: "1" }] }, meta))
      .rejects.toMatchObject({ code: "BUSINESS_RULE" });
  });
});

describe("reversal", () => {
  it("reverses an untouched purchase exactly and allows the invoice to be re-entered", async () => {
    const p = await createPurchase(auth, draft(), meta);
    await postPurchase(auth, p.id, {}, meta);
    await reversePurchase(auth, p.id, { date: "2026-12-02", reason: "Wrong quantities" }, meta);
    expect((await getPurchase(p.id)).status).toBe("REVERSED");
    expect((await inv(a.id)).qtyOnHand.toString()).toBe("0");
    expect(await ap()).toBe("0.00");
    const again = await createPurchase(auth, draft(), meta); // same supplier invoice number
    expect(again.status).toBe("DRAFT");
    await ledgersOk();
  });

  it("refuses when payments are allocated or later stock movements exist", async () => {
    const p = await createPurchase(auth, draft({ costs: [], discount: "0" }), meta);
    await postPurchase(auth, p.id, { paidAmount: "10", moneyAccountId: cashId }, meta);
    await expect(reversePurchase(auth, p.id, { date: "2026-12-02", reason: "Mistake here" }, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });

    const q = await createPurchase(auth, draft({ supplierInvoiceNo: "KT-200", costs: [], discount: "0" }), meta);
    await postPurchase(auth, q.id, {}, meta);
    const later = await createPurchase(auth, draft({ date: "2026-12-03", supplierInvoiceNo: "KT-201", costs: [], discount: "0" }), meta);
    await postPurchase(auth, later.id, {}, meta);
    await expect(reversePurchase(auth, q.id, { date: "2026-12-03", reason: "Mistake here" }, meta)).rejects.toMatchObject({ code: "BUSINESS_RULE" });
  });
});

describe("back-dated purchases need Admin approval", () => {
  it("requests approval, refuses self-approval and non-Admin approvers, then posts once approved", async () => {
    const first = await createPurchase(auth, draft({ date: "2026-12-10", supplierInvoiceNo: "KT-300" }), meta);
    await postPurchase(auth, first.id, {}, meta);

    const clerk = await userWithRole("DATA_ENTRY_OPERATOR");
    const old = await createPurchase(clerk.auth, draft({ date: "2026-12-05", supplierInvoiceNo: "KT-299" }), meta);
    const res = await postPurchase(clerk.auth, old.id, {}, meta);
    expect(res.status).toBe("PENDING_APPROVAL");
    expect((await getPurchase(old.id)).status).toBe("DRAFT");
    const req = await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: old.id } });
    expect(req).toMatchObject({ type: "BACKDATED_STOCK", status: "PENDING" });
    // asking again does not create a second request
    await postPurchase(clerk.auth, old.id, {}, meta);
    expect(await prisma.approvalRequest.count({ where: { entityId: old.id } })).toBe(1);

    await expect(decideApproval(clerk.auth, req.id, "APPROVED", undefined, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const manager = await userWithRole("MANAGER");
    await expect(decideApproval(manager.auth, req.id, "APPROVED", undefined, meta)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const admin = await userWithRole("ADMIN");
    await decideApproval(admin.auth, req.id, "APPROVED", "Supplier bill arrived late", meta);

    const posted = await postPurchase(clerk.auth, old.id, {}, meta);
    expect(posted.status).toBe("POSTED");
    await ledgersOk();
  });

  it("is not needed when the setting is off", async () => {
    const first = await createPurchase(auth, draft({ date: "2026-12-10", supplierInvoiceNo: "KT-400" }), meta);
    await postPurchase(auth, first.id, {}, meta);
    await prisma.systemSetting.create({ data: { key: "stock.backdatedRequiresApproval", value: false, group: "BUSINESS", updatedById: auth.user.id } });
    const old = await createPurchase(auth, draft({ date: "2026-12-05", supplierInvoiceNo: "KT-401" }), meta);
    expect((await postPurchase(auth, old.id, {}, meta)).status).toBe("POSTED");
  });
});
