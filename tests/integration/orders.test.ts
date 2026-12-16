import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createSale, deleteSale, postSale, reverseSale, updateSale } from "@/server/modules/sales/service";
import { cancelOrder, confirmOrder, createOrder, deleteOrder, listPendingLines, orderInvoiceLines, updateOrder } from "@/server/modules/sales/orders";
import { createCustomer } from "@/server/modules/customers/service";
import { customerBalance } from "@/server/posting/ledger";
import { runChecks } from "../../scripts/verify-ledgers";
import { POST as ordersPost } from "@/app/api/v1/orders/route";
import { POST as confirmPost } from "@/app/api/v1/orders/[id]/confirm/route";
import { POST as cancelPost } from "@/app/api/v1/orders/[id]/cancel/route";
import { freshDb, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithRole } from "../helpers";
import { call } from "../http";
import type { AuthContext } from "@/server/auth/session";

let admin: AuthContext;
let dealer: { id: string };
let soap: { id: string };
let rice: { id: string };

const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
const code = (e: unknown) => (e as { details?: { code?: string } }).details?.code;
const order = (id: string) => prisma.salesOrder.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { id: "asc" } } } });

async function confirmed(items = [{ productId: soap.id, qty: "10" }, { productId: rice.id, qty: "4" }], who = admin) {
  const o = await createOrder(who, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", items }, meta);
  await confirmOrder(admin, o.id, meta);
  return o.id;
}
const invoiceFrom = async (orderId: string, items: { productId: string; qty: string; rate?: string }[], who = admin) =>
  createSale(who, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", orderId, items }, meta);

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "110" });
  rice = await makeSellable({ name: "Rice", wholesale: "50", retail: "55", kg: true });
  await receiveStock(soap.id, "20", "80");
  await receiveStock(rice.id, "50", "40");
  dealer = await createCustomer(admin, { name: "Karim Traders", mobile: "01812345678", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "50000" }, meta);
});

describe("sales orders (plan §1.3, Q3)", () => {
  it("draft → confirmed gets an SO number and changes neither stock nor the books", async () => {
    const journals = await prisma.journalEntry.count();
    const movements = await prisma.stockMovement.count();
    const o = await createOrder(admin, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", deliveryDate: "2026-12-20", items: [{ productId: soap.id, qty: "30", discount: "50" }] }, meta);
    const d = await order(o.id);
    expect(d.orderNo.startsWith("DRAFT-")).toBe(true);
    expect([d.total.toString(), d.items[0].listRate.toString(), d.items[0].rateSetById]).toEqual(["2950", "100", null]);
    const c = await confirmOrder(admin, o.id, meta);
    expect(c.orderNo).toBe("SO-2627-000001");
    // more than in stock (20): confirmed anyway, nothing reserved
    expect((await prisma.inventory.findFirstOrThrow({ where: { productId: soap.id } })).qtyOnHand.toString()).toBe("20");
    expect([await prisma.journalEntry.count(), await prisma.stockMovement.count()]).toEqual([journals, movements]);
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("0");
    await expect(updateOrder(admin, o.id, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "1" }] }, meta)).rejects.toThrow(/Only draft orders/);
    await expect(deleteOrder(admin, o.id, meta)).rejects.toThrow(/Cancel a confirmed order/);
    expect(await prisma.auditLog.count({ where: { entity: "SalesOrder", entityId: o.id, action: "CONFIRM" } })).toBe(1);
    await ledgersOk();
  });

  it("partial then full invoicing; the pending quantity and status follow the posted invoices only", async () => {
    const id = await confirmed();
    const a = await invoiceFrom(id, [{ productId: soap.id, qty: "6" }]);
    expect((await order(id)).status).toBe("CONFIRMED"); // a draft invoice consumes nothing
    await postSale(admin, a.id, {}, meta);
    let o = await order(id);
    expect([o.status, o.items[0].invoicedQty.toString()]).toEqual(["PARTIALLY_INVOICED", "6"]);
    expect((await listPendingLines({})).map((l) => [l.product.name, l.pending])).toEqual([["Soap", "4.000"], ["Rice", "4.000"]]);
    expect((await orderInvoiceLines(id)).lines.map((l) => l.qty)).toEqual(["4.000", "4.000"]);
    await expect(invoiceFrom(id, [{ productId: soap.id, qty: "5" }])).rejects.toThrow(/only 4 is still pending/);
    await expect(invoiceFrom(id, [{ productId: (await makeSellable({ name: "Oil", wholesale: "1", retail: "1" })).id, qty: "1" }])).rejects.toThrow(/not on order/);
    const b = await invoiceFrom(id, [{ productId: soap.id, qty: "4" }, { productId: rice.id, qty: "4" }]);
    await postSale(admin, b.id, {}, meta);
    o = await order(id);
    expect(o.status).toBe("INVOICED");
    await expect(invoiceFrom(id, [{ productId: soap.id, qty: "1" }])).rejects.toThrow(/invoiced and cannot be invoiced/);
    expect(await listPendingLines({})).toEqual([]);

    // reversing an invoice makes its quantity pending again
    await reverseSale(admin, b.id, { date: TODAY, reason: "Wrong delivery" }, meta);
    o = await order(id);
    expect([o.status, o.items[0].invoicedQty.toString(), o.items[1].invoicedQty.toString()]).toEqual(["PARTIALLY_INVOICED", "6", "0"]);
    await ledgersOk();
  });

  it("no reservation: two orders compete for the last units; only one invoice posts (no negative stock)", async () => {
    const o1 = await confirmed([{ productId: soap.id, qty: "15" }]);
    const o2 = await confirmed([{ productId: soap.id, qty: "15" }]);
    const s1 = await invoiceFrom(o1, [{ productId: soap.id, qty: "15" }]);
    const s2 = await invoiceFrom(o2, [{ productId: soap.id, qty: "15" }]);
    const results = await Promise.allSettled([postSale(admin, s1.id, {}, meta), postSale(admin, s2.id, {}, meta)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(code(failed.reason)).toBe("INSUFFICIENT_STOCK");
    expect((await prisma.inventory.findFirstOrThrow({ where: { productId: soap.id } })).qtyOnHand.toString()).toBe("5");
    const statuses = [(await order(o1)).status, (await order(o2)).status].sort();
    expect(statuses).toEqual(["CONFIRMED", "INVOICED"]);
    await ledgersOk();
  });

  it("cancel: refused while a draft invoice exists; afterwards nothing more can be invoiced, and a reversal keeps it cancelled", async () => {
    const id = await confirmed();
    const a = await invoiceFrom(id, [{ productId: soap.id, qty: "2" }]);
    await postSale(admin, a.id, {}, meta);
    const draft = await invoiceFrom(id, [{ productId: soap.id, qty: "1" }]);
    await expect(cancelOrder(admin, id, { reason: "Customer cancelled" }, meta)).rejects.toSatisfy((e) => code(e) === "ORDER_HAS_DRAFT_INVOICES");
    await deleteSale(admin, draft.id, meta);
    await expect(cancelOrder(admin, id, { reason: "x" }, meta)).rejects.toThrow(/at least 5/);
    await cancelOrder(admin, id, { reason: "Customer cancelled the rest" }, meta);
    expect((await order(id)).status).toBe("CANCELLED");
    await expect(invoiceFrom(id, [{ productId: soap.id, qty: "1" }])).rejects.toThrow(/cancelled and cannot be invoiced/);
    await reverseSale(admin, a.id, { date: TODAY, reason: "Returned in full" }, meta);
    expect((await order(id)).status).toBe("CANCELLED");
    await expect(cancelOrder(admin, id, { reason: "Again please" }, meta)).rejects.toThrow(/cannot be cancelled/);
    expect(await prisma.auditLog.count({ where: { entity: "SalesOrder", entityId: id, action: "CANCEL" } })).toBe(1);
    await ledgersOk();
  });

  it("rate rule Q1: only sales:APPROVE changes an order rate; an invoice from the order may keep that approved rate", async () => {
    const deo = (await userWithRole("DATA_ENTRY_OPERATOR")).auth;
    await expect(createOrder(deo, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "2", rate: "95" }] }, meta))
      .rejects.toSatisfy((e) => code(e) === "RATE_CHANGE_NOT_ALLOWED");
    const o = await createOrder(admin, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "2", rate: "95" }] }, meta);
    expect((await order(o.id)).items[0].rateSetById).toBe(admin.user.id);
    // a data-entry user edits the draft without touching the rate: the approved rate and its setter stay
    await updateOrder(deo, o.id, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", note: "Call first", items: [{ productId: soap.id, qty: "3", rate: "95" }] }, meta);
    expect((await order(o.id)).items[0].rateSetById).toBe(admin.user.id);
    await confirmOrder(admin, o.id, meta);
    const s = await invoiceFrom(o.id, [{ productId: soap.id, qty: "3", rate: "95" }], deo);
    const line = await prisma.saleItem.findFirstOrThrow({ where: { saleId: s.id } });
    expect([line.rate.toString(), line.listRate.toString(), line.rateSetById]).toEqual(["95", "100", admin.user.id]);
    // a different rate is still refused for the data-entry user
    await expect(updateSale(deo, s.id, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", orderId: o.id, items: [{ productId: soap.id, qty: "3", rate: "90" }] }, meta))
      .rejects.toSatisfy((e) => code(e) === "RATE_CHANGE_NOT_ALLOWED");
    // and the same approved rate is not available on an invoice without the order
    await expect(createSale(deo, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "1", rate: "95" }] }, meta))
      .rejects.toSatisfy((e) => code(e) === "RATE_CHANGE_NOT_ALLOWED");
  });

  it("API: SR creates, cannot confirm or cancel; a sales manager confirms; idempotency key required", async () => {
    const sr = await userWithRole("SALES_REPRESENTATIVE");
    const acct = await userWithRole("SALES_MANAGER");
    const body = { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "2" }] };
    const noKey = await call(ordersPost, "/api/v1/orders", sr, { method: "POST", body });
    expect([noKey.status, noKey.json.error?.message]).toEqual([422, "Idempotency-Key header is required"]);
    const created = await call(ordersPost, "/api/v1/orders", sr, { method: "POST", body, idempotencyKey: "order-key-0001" });
    expect(created.status).toBe(200);
    const id = (created.json.data as { id: string }).id;
    expect((await call(confirmPost, `/api/v1/orders/${id}/confirm`, sr, { method: "POST", params: { id }, idempotencyKey: "confirm-0001" })).status).toBe(403);
    const ok = await call(confirmPost, `/api/v1/orders/${id}/confirm`, acct, { method: "POST", params: { id }, idempotencyKey: "confirm-0002" });
    expect(ok.status).toBe(200);
    expect((await call(cancelPost, `/api/v1/orders/${id}/cancel`, sr, { method: "POST", params: { id }, body: { reason: "Not needed" }, idempotencyKey: "cancel-0001" })).status).toBe(403);
  });
});
