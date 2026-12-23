import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ownerDb } from "../owner-db";
import { createSale, getSale, postSale, requestSaleApproval, reverseSale, setDeliveryStatus, updateSale, withdrawSaleApprovals, deleteSale } from "@/server/modules/sales/service";
import { decide } from "@/server/modules/approvals/decide";
import { createCustomer } from "@/server/modules/customers/service";
import { updateSettings } from "@/server/modules/settings/service";
import { customerBalance, accountBalance } from "@/server/posting/ledger";
import { runChecks } from "../../scripts/verify-ledgers";
import { fundAccount, freshDb, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithCustomRole, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";
import { POST as salesPost, GET as salesGet } from "@/app/api/v1/sales/route";
import { POST as salePostRoute } from "@/app/api/v1/sales/[id]/post/route";
import { POST as saleReverseRoute } from "@/app/api/v1/sales/[id]/reverse/route";
import { DELETE as saleDeleteRoute } from "@/app/api/v1/sales/[id]/route";
import { GET as saleExport } from "@/app/api/v1/sales/export/route";
import { call } from "../http";

let admin: AuthContext;
let cashId: string;
let soap: { id: string };
let rice: { id: string };
let dealer: { id: string };

const walkIn = () => prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
const inv = (productId: string) => prisma.inventory.findFirstOrThrow({ where: { productId } });
const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
const code = (e: unknown) => ((e as { details?: { code?: string } }).details?.code);
async function refusal(p: Promise<unknown>) {
  try { await p; } catch (e) { return e as Error & { details?: { code?: string } }; }
  throw new Error("expected a refusal");
}

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "100000");
  soap = await makeSellable({ name: "Soap", wholesale: "90", retail: "100" });
  rice = await makeSellable({ name: "Rice", wholesale: "55", retail: "60", kg: true });
  await receiveStock(soap.id, "100", "80");
  await receiveStock(rice.id, "50", "50");
  dealer = await createCustomer(admin, { name: "Karim Traders", mobile: "01812345678", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "50000" }, meta);
});

const draft = (over: Record<string, unknown> = {}) => ({
  date: TODAY, customerId: dealer.id, channel: "WHOLESALE",
  items: [{ productId: soap.id, qty: "10" }, { productId: rice.id, qty: "2.5" }], ...over,
});

describe("posting an invoice", () => {
  it("credit sale: wholesale prices, stock out at WAC, AR / Sales / COGS / Inventory, balanced books", async () => {
    const s = await createSale(admin, draft({ deliveryCharge: "50", roundOff: "0.50" }), meta);
    const d = await getSale(s.id);
    expect(d.items.map((i) => [i.listRate.toString(), i.rate.toString()])).toEqual([["90", "90"], ["55", "55"]]);
    const r = await postSale(admin, s.id, {}, meta);
    expect(r.invoiceNo).toBe("INV-2627-000001");
    const p = await prisma.sale.findUniqueOrThrow({ where: { id: s.id }, include: { items: { orderBy: { id: "asc" } } } });
    expect(p.subtotal.toString()).toBe("1037.5"); // 900 + 137.50
    expect(p.grandTotal.toString()).toBe("1088");
    expect(p.costTotal.toString()).toBe("925"); // 10×80 + 2.5×50
    expect(p.items.map((i) => i.unitCost.toString())).toEqual(["80", "50"]);
    expect(p.paymentStatus).toBe("UNPAID");
    expect((await inv(soap.id)).qtyOnHand.toString()).toBe("90");
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("1088");
    const je = await prisma.journalEntry.findUniqueOrThrow({ where: { id: p.journalEntryId! }, include: { lines: { include: { account: true } } } });
    const by = (k: string) => je.lines.filter((l) => l.account.systemKey === k).map((l) => [l.debit.toString(), l.credit.toString()]);
    expect(by("AR")).toEqual([["1088", "0"]]);
    expect(by("SALES_WHOLESALE")).toEqual([["0", "1037.5"]]);
    expect(by("DELIVERY_INCOME")).toEqual([["0", "50"]]);
    expect(by("ROUNDING")).toEqual([["0", "0.5"]]);
    expect(by("COGS")).toEqual([["925", "0"]]);
    expect(by("INVENTORY")).toEqual([["0", "925"]]);
    await ledgersOk();
  });

  it("cash sale: the payment at sale is a receipt allocated to the invoice; invoice discount posts to Sales Discount", async () => {
    const s = await createSale(admin, draft({ invoiceDiscount: "37.50" }), meta);
    const r = await postSale(admin, s.id, { paidAmount: "1000", moneyAccountId: cashId }, meta);
    expect(r.receiptNo).toBe("MR-2627-000001");
    const p = await prisma.sale.findUniqueOrThrow({ where: { id: s.id }, include: { items: true, paymentAtSale: { include: { allocations: true } } } });
    expect(p.grandTotal.toString()).toBe("1000");
    expect(p.paymentStatus).toBe("PAID");
    expect(p.paymentAtSale!.allocations.map((a) => a.amount.toString())).toEqual(["1000"]);
    expect(p.items.reduce((a, i) => a + Number(i.invoiceDiscountShare), 0)).toBe(37.5);
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("0");
    const sd = await prisma.chartOfAccount.findUniqueOrThrow({ where: { systemKey: "SALES_DISCOUNT" } });
    expect((await accountBalance(prisma, sd.id)).toString()).toBe("37.5");
    await ledgersOk();
  });

  it("refuses insufficient stock (no negative stock) and leaves nothing behind", async () => {
    const s = await createSale(admin, draft({ items: [{ productId: soap.id, qty: "101" }] }), meta);
    const e = await refusal(postSale(admin, s.id, {}, meta));
    expect(code(e)).toBe("INSUFFICIENT_STOCK");
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("DRAFT");
    expect((await inv(soap.id)).qtyOnHand.toString()).toBe("100");
  });

  it("two invoices racing for the last units: one posts, the other is refused", async () => {
    const a = await createSale(admin, draft({ items: [{ productId: soap.id, qty: "60" }] }), meta);
    const b = await createSale(admin, draft({ items: [{ productId: soap.id, qty: "60" }] }), meta);
    const res = await Promise.allSettled([postSale(admin, a.id, {}, meta), postSale(admin, b.id, {}, meta)]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await inv(soap.id)).qtyOnHand.toString()).toBe("40");
    await ledgersOk();
  });

  it("re-resolves prices at posting: unchanged lines take the new price and the user sees the new total first", async () => {
    const s = await createSale(admin, draft({ items: [{ productId: soap.id, qty: "10" }] }), meta);
    await prisma.product.update({ where: { id: soap.id }, data: { wholesalePrice: "95" } });
    const e = await refusal(postSale(admin, s.id, {}, meta));
    expect(code(e)).toBe("PRICES_UPDATED");
    expect(e.message).toMatch(/900\.00 → ৳950\.00/);
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: s.id } })).grandTotal.toString()).toBe("950");
    await postSale(admin, s.id, {}, meta);
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: s.id } })).grandTotal.toString()).toBe("950");
  });

  it("uses the customer's special price valid on the date", async () => {
    await prisma.customerProductPrice.create({ data: { customerId: dealer.id, productId: soap.id, price: "85", validFrom: new Date("2026-12-01T00:00:00Z") } });
    const s = await createSale(admin, draft({ items: [{ productId: soap.id, qty: "1" }] }), meta);
    expect((await getSale(s.id)).items[0].listRate.toString()).toBe("85");
  });
});

describe("rates (decision Q1) and discounts (decision Q8)", () => {
  it("only sales:APPROVE may change a rate; the setter is recorded and audited, and the rate survives edits by others", async () => {
    const deo = await userWithRole("DATA_ENTRY_OPERATOR"); // sales CREATE/EDIT, no APPROVE
    const e = await refusal(createSale(deo.auth, draft({ items: [{ productId: soap.id, qty: "1", rate: "95" }] }), meta));
    expect(code(e)).toBe("RATE_CHANGE_NOT_ALLOWED");
    const sm = await userWithRole("SALES_MANAGER"); // holds sales:APPROVE
    const s = await createSale(sm.auth, draft({ items: [{ productId: soap.id, qty: "1", rate: "95" }] }), meta);
    let it = (await getSale(s.id)).items[0];
    expect([it.rate.toString(), it.listRate.toString(), it.rateSetById]).toEqual(["95", "90", sm.user.id]);
    expect(await prisma.auditLog.count({ where: { entity: "Sale", entityId: s.id, action: "RATE_CHANGE" } })).toBe(1);
    // the data-entry user edits the quantity: the authorised rate is kept with its setter
    await updateSale(deo.auth, s.id, draft({ items: [{ productId: soap.id, qty: "2", rate: "95" }] }), meta);
    it = (await getSale(s.id)).items[0];
    expect([it.qty.toString(), it.rate.toString(), it.rateSetById]).toEqual(["2", "95", sm.user.id]);
    // but cannot set another rate
    expect(code(await refusal(updateSale(deo.auth, s.id, draft({ items: [{ productId: soap.id, qty: "2", rate: "96" }] }), meta)))).toBe("RATE_CHANGE_NOT_ALLOWED");
    // an accountant (sales:POST) posts it
    const acc = await userWithRole("ACCOUNTANT");
    await postSale(acc.auth, s.id, {}, meta);
  });

  it("the database refuses a changed rate without a setter", async () => {
    const s = await createSale(admin, draft({ items: [{ productId: soap.id, qty: "1" }] }), meta);
    const item = (await getSale(s.id)).items[0];
    await expect(prisma.saleItem.update({ where: { id: item.id }, data: { rate: "70", lineTotal: "70" } })).rejects.toThrow(/si_rate_set_by/);
  });

  it("with price editing switched off nobody may change a rate, not even the Super Admin", async () => {
    await updateSettings(admin, { "pricing.allowPriceEdit": false }, meta);
    expect(code(await refusal(createSale(admin, draft({ items: [{ productId: soap.id, qty: "1", rate: "95" }] }), meta)))).toBe("RATE_CHANGE_NOT_ALLOWED");
  });

  it("anyone who may create invoices may discount, within the configured limits", async () => {
    const deo = await userWithRole("DATA_ENTRY_OPERATOR");
    const s = await createSale(deo.auth, draft({ items: [{ productId: soap.id, qty: "10", discount: "50" }], invoiceDiscount: "20" }), meta);
    expect((await getSale(s.id)).grandTotal.toString()).toBe("830");
    await updateSettings(admin, { "discount.maxItemDiscountPercent": "5" }, meta);
    await expect(createSale(deo.auth, draft({ items: [{ productId: soap.id, qty: "10", discount: "50" }] }), meta)).rejects.toThrow(/5%/);
  });
});

describe("below-cost approval (decisions Q1, Q8)", () => {
  // WAC of soap is 80; wholesale price 90. A 15-per-unit discount makes the net price 75.
  const below = () => draft({ items: [{ productId: soap.id, qty: "10", discount: "150" }] });

  it("a discount below WAC needs an independent approval, for every user including the Super Admin", async () => {
    const s = await createSale(admin, below(), meta);
    expect((await getSale(s.id)).belowCost.map((l) => [l.netUnit, l.wac, l.lossPerUnit])).toEqual([["75.0000", "80.0000", "5.0000"]]);
    const e = await refusal(postSale(admin, s.id, {}, meta));
    expect(code(e)).toBe("BELOW_COST_APPROVAL_REQUIRED");
    expect(await prisma.auditLog.count({ where: { entity: "Sale", entityId: s.id, action: "POST_REFUSED" } })).toBe(1);
    expect((await inv(soap.id)).qtyOnHand.toString()).toBe("100");
  });

  it("an invoice-discount alone can also take a line below cost", async () => {
    const s = await createSale(admin, draft({ items: [{ productId: soap.id, qty: "10" }], invoiceDiscount: "101" }), meta);
    expect(code(await refusal(postSale(admin, s.id, {}, meta)))).toBe("BELOW_COST_APPROVAL_REQUIRED");
  });

  it("maker ≠ checker: requester, creator and poster cannot be the approver", async () => {
    const maker = await userWithRole("SALES_MANAGER");
    const s = await createSale(maker.auth, below(), meta);
    const req = await requestSaleApproval(maker.auth, s.id, { type: "PRICE_BELOW_COST", reason: "Clearance of old stock" }, meta);
    // locked while pending
    await expect(updateSale(maker.auth, s.id, below(), meta)).rejects.toThrow(/waiting for approval/);
    // the requester (also the creator) cannot decide, nor can the Super Admin decide a request it made
    await expect(decide(maker.auth, req.id, "APPROVED", null, meta)).rejects.toThrow(/created this invoice|own request/);
    // a user without sales:APPROVE cannot decide
    const acc = await userWithRole("ACCOUNTANT"); // approvals ALL, sales:APPROVE missing
    await expect(decide(acc.auth, req.id, "APPROVED", null, meta)).rejects.toThrow(/permission/);
    const mgr = await userWithRole("MANAGER");
    await decide(mgr.auth, req.id, "APPROVED", null, meta);
    // the approver cannot post it
    expect(code(await refusal(postSale(mgr.auth, s.id, {}, meta)))).toBe("APPROVER_CANNOT_POST");
    const r = await postSale(admin, s.id, {}, meta);
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: r.id } })).belowCostApprovalId).toBe(req.id);
    await ledgersOk();
  });

  it("an approval matches posting exactly when the average cost has more decimals than paisa", async () => {
    await receiveStock(soap.id, "3", "81.33"); // WAC (8000 + 243.99) / 103 = 80.0387…
    const s = await createSale(admin, draft({ items: [{ productId: soap.id, qty: "1", discount: "10" }] }), meta); // net 80; posting cost 1 × 80.0387 → 80.04
    const req = await requestSaleApproval(admin, s.id, { type: "PRICE_BELOW_COST", reason: "Matching rounding" }, meta);
    await decide((await userWithRole("MANAGER")).auth, req.id, "APPROVED", null, meta);
    await postSale(admin, s.id, {}, meta);
    await ledgersOk();
  });

  it("editing an approved draft voids the approval; a higher loss at posting needs a new one", async () => {
    const s = await createSale(admin, below(), meta);
    const req = await requestSaleApproval(admin, s.id, { type: "PRICE_BELOW_COST", reason: "Clearance of old stock" }, meta);
    const mgr = await userWithRole("MANAGER");
    await decide(mgr.auth, req.id, "APPROVED", null, meta);
    await updateSale(admin, s.id, draft({ items: [{ productId: soap.id, qty: "10", discount: "160" }] }), meta);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("CANCELLED");
    expect(code(await refusal(postSale(admin, s.id, {}, meta)))).toBe("BELOW_COST_APPROVAL_REQUIRED");
    // new approval, then WAC rises (a dearer purchase): the loss per unit grows, so it no longer covers it
    const req2 = await requestSaleApproval(admin, s.id, { type: "PRICE_BELOW_COST", reason: "Clearance of old stock" }, meta);
    await decide(mgr.auth, req2.id, "APPROVED", null, meta);
    await receiveStock(soap.id, "100", "100", TODAY); // WAC 80 → 90
    expect(code(await refusal(postSale(admin, s.id, {}, meta)))).toBe("BELOW_COST_APPROVAL_REQUIRED");
  });

  it("withdrawing a request unlocks the draft", async () => {
    const s = await createSale(admin, below(), meta);
    await requestSaleApproval(admin, s.id, { type: "PRICE_BELOW_COST", reason: "Clearance of old stock" }, meta);
    await withdrawSaleApprovals(admin, s.id, meta);
    await updateSale(admin, s.id, draft(), meta);
  });

  it("the database refuses a posted below-cost invoice without an approval, even by direct SQL", async () => {
    const s = await createSale(admin, below(), meta);
    const items = await prisma.saleItem.findMany({ where: { saleId: s.id } });
    for (const i of items) await prisma.saleItem.update({ where: { id: i.id }, data: { unitCost: "80" } });
    await expect(prisma.sale.update({ where: { id: s.id }, data: { status: "POSTED", postedById: admin.user.id, postedAt: new Date() } })).rejects.toThrow(/DMS_BELOW_COST/);
  });
});

describe("credit limit", () => {
  it("over the limit needs an approved override by another user; a larger exposure needs a new one", async () => {
    await prisma.customer.update({ where: { id: dealer.id }, data: { creditLimit: "500" } });
    const s = await createSale(admin, draft({ items: [{ productId: soap.id, qty: "10" }] }), meta); // 900
    expect(code(await refusal(postSale(admin, s.id, {}, meta)))).toBe("CREDIT_LIMIT_EXCEEDED");
    // paying 400 now keeps it within the limit
    const s2 = await createSale(admin, draft({ items: [{ productId: soap.id, qty: "10" }] }), meta);
    await postSale(admin, s2.id, { paidAmount: "400", moneyAccountId: cashId }, meta);
    // balance 500 now; the first invoice needs an override
    const req = await requestSaleApproval(admin, s.id, { type: "CREDIT_LIMIT_OVERRIDE", reason: "Regular dealer, pays monthly" }, meta);
    expect((req.payload as { exposure: string }).exposure).toBe("1400.00");
    const mgr = await userWithRole("MANAGER");
    await decide(mgr.auth, req.id, "APPROVED", null, meta);
    const r = await postSale(admin, s.id, {}, meta);
    const p = await prisma.sale.findUniqueOrThrow({ where: { id: r.id } });
    expect([p.creditOverride, p.creditApprovedById]).toEqual([true, mgr.user.id]);
    await expect(prisma.sale.update({ where: { id: p.id }, data: { creditApprovedById: admin.user.id } })).rejects.toThrow(/DMS_IMMUTABLE/);
  });
});

describe("Walk-in Customer (decisions Q6, Q9)", () => {
  it("must pay exactly the total at posting; it never holds a balance", async () => {
    const w = await walkIn();
    const s = await createSale(admin, { date: TODAY, customerId: w.id, channel: "RETAIL", items: [{ productId: soap.id, qty: "2" }], roundOff: "-0.00" }, meta);
    expect(code(await refusal(postSale(admin, s.id, {}, meta)))).toBe("WALKIN_FULL_PAYMENT");
    expect(code(await refusal(postSale(admin, s.id, { paidAmount: "150", moneyAccountId: cashId }, meta)))).toBe("WALKIN_FULL_PAYMENT");
    await expect(requestSaleApproval(admin, s.id, { type: "CREDIT_LIMIT_OVERRIDE", reason: "Walk-in credit please" }, meta)).rejects.toThrow(/cash-only/);
    await postSale(admin, s.id, { paidAmount: "200", moneyAccountId: cashId }, meta);
    expect((await customerBalance(prisma, w.id)).toString()).toBe("0");
    await ledgersOk();
  });

  it("the database refuses an unpaid walk-in invoice", async () => {
    const w = await walkIn();
    const s = await createSale(admin, { date: TODAY, customerId: w.id, channel: "RETAIL", items: [{ productId: soap.id, qty: "1" }] }, meta);
    await expect(prisma.sale.update({ where: { id: s.id }, data: { status: "POSTED", postedById: admin.user.id, postedAt: new Date() } })).rejects.toThrow(/DMS_WALKIN/);
  });
});

describe("round-off (decisions Q5, Q10)", () => {
  it("defaults to ±1.00; larger values are refused at save and posting", async () => {
    await expect(createSale(admin, draft({ roundOff: "1.01" }), meta)).rejects.toThrow(/±৳1\.00/);
    const s = await createSale(admin, draft({ roundOff: "-1.00" }), meta);
    await updateSettings(admin, { "sales.roundOffLimit": "0.50" }, meta);
    await expect(postSale(admin, s.id, {}, meta)).rejects.toThrow(/±৳0\.50/);
  });

  it("only an Admin or Super Admin may change the limit; custom roles with settings:APPROVE and others are refused; changes are audited", async () => {
    const a = await userWithRole("ADMIN");
    await updateSettings(a.auth, { "sales.roundOffLimit": "5" }, meta);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "UPDATE_SETTINGS" }, orderBy: { createdAt: "desc" } });
    expect([log.before, log.after]).toEqual([{ "sales.roundOffLimit": "1.00" }, { "sales.roundOffLimit": "5.00" }]);
    await updateSettings(admin, { "sales.roundOffLimit": "2.50" }, meta);
    const custom = await userWithCustomRole("SETTINGS_APPROVER", [["settings", "VIEW"], ["settings", "EDIT"], ["settings", "APPROVE"]]);
    await expect(updateSettings(custom.auth, { "sales.roundOffLimit": "3" }, meta)).rejects.toThrow(/Admin or Super Admin/);
    const acc = await userWithRole("ACCOUNTANT");
    await expect(updateSettings(acc.auth, { "sales.roundOffLimit": "3" }, meta)).rejects.toThrow();
    await expect(updateSettings(a.auth, { "sales.roundOffLimit": "10.01" }, meta)).rejects.toThrow();
    await expect(updateSettings(a.auth, { "sales.roundOffLimit": "-1" }, meta)).rejects.toThrow();
  });

  it("the database refuses a round-off above ±10", async () => {
    const s = await createSale(admin, draft(), meta);
    await expect(prisma.sale.update({ where: { id: s.id }, data: { roundOff: "10.01" } })).rejects.toThrow(/s_round_off_backstop/);
  });
});

describe("posted invoices are immutable; corrections by reversal", () => {
  it("reverses a cash invoice: stock back, payment refunded, nothing left on the ledgers", async () => {
    const s = await createSale(admin, draft(), meta);
    await postSale(admin, s.id, { paidAmount: "500", moneyAccountId: cashId }, meta);
    const cash = await prisma.moneyAccount.findUniqueOrThrow({ where: { id: cashId } });
    const before = await accountBalance(prisma, cash.coaId);
    const acc = await userWithRole("ACCOUNTANT"); // no sales:APPROVE
    await expect(reverseSale(acc.auth, s.id, { date: TODAY, reason: "Wrong customer" }, meta)).rejects.toThrow(/approve permission/);
    await expect(reverseSale(admin, s.id, { date: TODAY, reason: "" }, meta)).rejects.toThrow();
    await reverseSale(admin, s.id, { date: TODAY, reason: "Wrong customer" }, meta);
    const p = await prisma.sale.findUniqueOrThrow({ where: { id: s.id }, include: { paymentAtSale: true } });
    expect([p.status, p.paymentAtSale!.status]).toEqual(["REVERSED", "REVERSED"]);
    expect((await inv(soap.id)).qtyOnHand.toString()).toBe("100");
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("0");
    expect((await accountBalance(prisma, cash.coaId)).toString()).toBe(before.minus(500).toString());
    await ledgersOk();
  });

  it("refuses edits and deletes of a posted invoice, in the service and the database", async () => {
    const s = await createSale(admin, draft(), meta);
    await postSale(admin, s.id, {}, meta);
    await expect(updateSale(admin, s.id, draft(), meta)).rejects.toThrow(/Only draft/);
    await expect(deleteSale(admin, s.id, meta)).rejects.toThrow(/never deleted/);
    await expect(prisma.sale.update({ where: { id: s.id }, data: { grandTotal: "1" } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ownerDb.sale.delete({ where: { id: s.id } })).rejects.toThrow(/DMS_IMMUTABLE/);
    const item = await prisma.saleItem.findFirstOrThrow({ where: { saleId: s.id } });
    await expect(prisma.saleItem.update({ where: { id: item.id }, data: { qty: "1" } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ownerDb.saleItem.delete({ where: { id: item.id } })).rejects.toThrow(/DMS_IMMUTABLE/);
    const wh = await prisma.warehouse.findFirstOrThrow();
    await expect(prisma.sale.create({ data: { invoiceNo: "X-1", date: new Date(), channel: "RETAIL", customerId: dealer.id, warehouseId: wh.id, subtotal: "0", grandTotal: "0", status: "POSTED", createdById: admin.user.id } })).rejects.toThrow(/DMS_SALE_INVALID/);
  });

  it("delivery status moves forward only and records who delivered", async () => {
    const s = await createSale(admin, draft(), meta);
    await expect(setDeliveryStatus(admin, s.id, { status: "PACKED" }, meta)).rejects.toThrow(/posted/);
    await postSale(admin, s.id, {}, meta);
    await setDeliveryStatus(admin, s.id, { status: "PACKED" }, meta);
    await setDeliveryStatus(admin, s.id, { status: "DELIVERED" }, meta);
    await expect(setDeliveryStatus(admin, s.id, { status: "DISPATCHED" }, meta)).rejects.toThrow(/already delivered/);
    const p = await prisma.sale.findUniqueOrThrow({ where: { id: s.id } });
    expect([p.deliveryStatus, p.deliveredById]).toEqual(["DELIVERED", admin.user.id]);
    expect(await prisma.auditLog.count({ where: { entityId: s.id, action: "DELIVERY_STATUS" } })).toBe(2);
  });
});

describe("API", () => {
  it("applies the same rules through the API as on screen", async () => {
    const deo = await userWithRole("DATA_ENTRY_OPERATOR");
    const r1 = await call(salesPost, "/api/v1/sales", deo, { method: "POST", body: draft({ items: [{ productId: soap.id, qty: "1", rate: "95" }] }), idempotencyKey: "test-key-k-rate" });
    expect([r1.status, r1.json.error?.message]).toEqual([422, expect.stringMatching(/rate/i)]);
    const r2 = await call(salesPost, "/api/v1/sales", deo, { method: "POST", body: draft({ items: [{ productId: soap.id, qty: "10", discount: "150" }] }), idempotencyKey: "test-key-k-disc" });
    expect(r2.status).toBe(200);
    const id = (r2.json.data as { id: string }).id;
    // the data-entry operator cannot post (no sales:POST)
    expect((await call(salePostRoute, `/api/v1/sales/${id}/post`, deo, { method: "POST", params: { id }, body: {}, idempotencyKey: "test-key-k-p0" })).status).toBe(403);
    // the Super Admin posting a below-cost discount through the API is refused
    const sa = await superAdmin();
    const r3 = await call(salePostRoute, `/api/v1/sales/${id}/post`, sa, { method: "POST", params: { id }, body: {}, idempotencyKey: "test-key-k-p1" });
    expect([r3.status, r3.json.error?.message]).toEqual([422, expect.stringMatching(/below cost/i)]);
  });

  it("the same idempotency key posts once; reversal needs sales:APPROVE; posted invoices cannot be deleted", async () => {
    const sa = await superAdmin();
    const s = await createSale(admin, draft(), meta);
    const a = await call(salePostRoute, `/api/v1/sales/${s.id}/post`, sa, { method: "POST", params: { id: s.id }, body: {}, idempotencyKey: "test-key-same" });
    const b = await call(salePostRoute, `/api/v1/sales/${s.id}/post`, sa, { method: "POST", params: { id: s.id }, body: {}, idempotencyKey: "test-key-same" });
    expect([a.status, b.status, a.json.error?.message]).toEqual([200, 200, undefined]);
    expect(await prisma.journalEntry.count({ where: { source: "SALE" } })).toBe(1);
    const acc = await userWithRole("ACCOUNTANT");
    expect((await call(saleReverseRoute, `/api/v1/sales/${s.id}/reverse`, acc, { method: "POST", params: { id: s.id }, body: { date: TODAY, reason: "Wrong" }, idempotencyKey: "test-key-r1" })).status).toBe(403);
    expect((await call(saleDeleteRoute, `/api/v1/sales/${s.id}`, sa, { method: "DELETE", params: { id: s.id } })).status).toBe(422);
    const list = await call(salesGet, "/api/v1/sales?status=POSTED", acc);
    expect((list.json.data as { total: number }).total).toBe(1);
    const csv = await call(saleExport, "/api/v1/sales/export", sa);
    expect(csv.text).toContain("INV-2627-000001");
    expect((await call(saleExport, "/api/v1/sales/export", await userWithRole("DATA_ENTRY_OPERATOR"))).status).toBe(403);
  });
});
