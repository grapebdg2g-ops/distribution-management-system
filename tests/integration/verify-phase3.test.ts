import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createSale, postSale } from "@/server/modules/sales/service";
import { confirmOrder, createOrder } from "@/server/modules/sales/orders";
import { createCustomer } from "@/server/modules/customers/service";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, makeSellable, meta, receiveStock, superAdmin, TODAY } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

let admin: AuthContext;
const failing = async () => (await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok).map((r) => r.name);

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
});

describe("db:verify Phase 3 checks", () => {
  it("pass on real postings and catch a tampered order quantity", async () => {
    const soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "100" });
    await receiveStock(soap.id, "20", "80");
    const dealer = await createCustomer(admin, { name: "Karim Traders", mobile: "01812345678", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "50000" }, meta);
    const o = await createOrder(admin, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "5" }] }, meta);
    await confirmOrder(admin, o.id, meta);
    const s = await createSale(admin, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", orderId: o.id, items: [{ productId: soap.id, qty: "3" }] }, meta);
    await postSale(admin, s.id, {}, meta);
    expect(await failing()).toEqual([]);

    await prisma.salesOrderItem.updateMany({ where: { orderId: o.id }, data: { invoicedQty: "5" } });
    expect(await failing()).toEqual(["Order invoiced quantities equal the posted invoices made from them"]);
    await prisma.salesOrderItem.updateMany({ where: { orderId: o.id }, data: { invoicedQty: "3" } });
    expect(await failing()).toEqual([]);
  });
});
