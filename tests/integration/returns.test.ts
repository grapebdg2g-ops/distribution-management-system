import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ownerDb } from "../owner-db";
import { createSale, postSale, reverseSale } from "@/server/modules/sales/service";
import { createSalesReturn, deleteSalesReturn, postSalesReturn, returnableLines } from "@/server/modules/sales/returns";
import { createCustomer } from "@/server/modules/customers/service";
import { customerBalance, accountBalance } from "@/server/posting/ledger";
import { saleDues } from "@/server/modules/sales/dues";
import { runChecks } from "../../scripts/verify-ledgers";
import { POST as returnsPost } from "@/app/api/v1/sales-returns/route";
import { freshDb, fundAccount, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithRole } from "../helpers";
import { call } from "../http";
import type { AuthContext } from "@/server/auth/session";

let admin: AuthContext;
let cashId: string;
let dealer: { id: string };
let soap: { id: string };
let rice: { id: string };

const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
const inv = (productId: string) => prisma.inventory.findFirstOrThrow({ where: { productId } });
const code = (e: unknown) => (e as { details?: { code?: string } }).details?.code;
const bal = async (key: string) => (await accountBalance(prisma, (await prisma.chartOfAccount.findUniqueOrThrow({ where: { systemKey: key } })).id)).toString();

/** Soap 10 × 100 (WAC 80) and rice 4 × 50 (WAC 40); invoice discount 60 shared 50 / 10. */
async function sale(customerId = dealer.id, pay?: string) {
  const s = await createSale(admin, { date: TODAY, customerId, channel: customerId === dealer.id ? "WHOLESALE" : "RETAIL", items: [{ productId: soap.id, qty: "10" }, { productId: rice.id, qty: "4" }], invoiceDiscount: "60" }, meta);
  await postSale(admin, s.id, pay ? { paidAmount: pay, moneyAccountId: cashId } : {}, meta);
  return prisma.sale.findUniqueOrThrow({ where: { id: s.id }, include: { items: { orderBy: { id: "asc" } } } });
}

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "5000");
  soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "100" });
  rice = await makeSellable({ name: "Rice", wholesale: "50", retail: "50", kg: true });
  await receiveStock(soap.id, "100", "80");
  await receiveStock(rice.id, "50", "40");
  dealer = await createCustomer(admin, { name: "Karim Traders", mobile: "01812345678", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "50000" }, meta);
});

describe("sales returns (Q4)", () => {
  it("credits the net price actually charged (incl. the invoice-discount share), restocks at the original cost", async () => {
    const s = await sale(); // 1000 + 200 − 60 = 1140
    const [soapLine] = s.items;
    expect(soapLine.invoiceDiscountShare.toString()).toBe("50");
    const r = await createSalesReturn(admin, { date: TODAY, saleId: s.id, items: [{ saleItemId: soapLine.id, qty: "3" }], reason: "Torn wrappers" }, meta);
    expect(r.total.toString()).toBe("285"); // 950 × 3/10
    const p = await postSalesReturn(admin, r.id, {}, meta);
    expect(p.returnNo).toBe("SR-2627-000001");
    expect((await inv(soap.id)).qtyOnHand.toString()).toBe("93");
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("855");
    expect((await saleDues(prisma, { saleIds: [s.id] }))[0].due).toBe("855.00");
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: s.id } })).paymentStatus).toBe("PARTIAL");
    expect(await bal("SALES_RETURNS")).toBe("285");
    const item = await prisma.salesReturnItem.findFirstOrThrow({ where: { returnId: r.id } });
    expect([item.unitCost.toString(), item.rate.toString()]).toEqual(["80", "95"]);
    const mv = await prisma.stockMovement.findFirstOrThrow({ where: { sourceType: "SALES_RETURN", sourceId: r.id } });
    expect(mv.totalCost.toString()).toBe("240");
    expect(await prisma.auditLog.count({ where: { entityId: r.id, action: "POST" } })).toBe(1);
    await ledgersOk();
  });

  it("several returns cannot exceed the sold quantity or the line's net value; the last one takes the remainder", async () => {
    const s = await sale();
    const rl = s.items[1]; // rice 4 kg, net 200 − 10 = 190
    for (const q of ["1.333", "1.333"]) await postSalesReturn(admin, (await createSalesReturn(admin, { date: TODAY, saleId: s.id, items: [{ saleItemId: rl.id, qty: q }] }, meta)).id, {}, meta);
    const left = (await returnableLines(s.id)).lines[1];
    expect(left.returnable).toBe("1.334");
    expect(code(await createSalesReturn(admin, { date: TODAY, saleId: s.id, items: [{ saleItemId: rl.id, qty: "1.5" }] }, meta).catch((e) => e))).toBe("RETURN_EXCEEDS");
    // two drafts for the rest: the second to post is refused
    const a = await createSalesReturn(admin, { date: TODAY, saleId: s.id, items: [{ saleItemId: rl.id, qty: "1.334" }] }, meta);
    const b = await createSalesReturn(admin, { date: TODAY, saleId: s.id, items: [{ saleItemId: rl.id, qty: "1" }] }, meta);
    await postSalesReturn(admin, a.id, {}, meta);
    expect(code(await postSalesReturn(admin, b.id, {}, meta).catch((e) => e))).toBe("RETURN_EXCEEDS");
    const credited = await prisma.salesReturnItem.aggregate({ where: { saleItemId: rl.id, return: { status: "POSTED" } }, _sum: { lineTotal: true } });
    expect(credited._sum.lineTotal!.toString()).toBe("190");
    expect((await inv(rice.id)).qtyOnHand.toString()).toBe("50");
    await deleteSalesReturn(admin, b.id, meta);
    await ledgersOk();
  });

  it("a damaged return does not go back into stock: Dr Damaged Stock / Cr COGS", async () => {
    const s = await sale();
    const r = await createSalesReturn(admin, { date: TODAY, saleId: s.id, restock: false, items: [{ saleItemId: s.items[0].id, qty: "2" }] }, meta);
    await postSalesReturn(admin, r.id, {}, meta);
    expect((await inv(soap.id)).qtyOnHand.toString()).toBe("90");
    expect(await prisma.stockMovement.count({ where: { sourceId: r.id } })).toBe(0);
    expect(await bal("STOCK_DAMAGE")).toBe("160");
    await ledgersOk();
  });

  it("refund to a registered customer goes out of the money account under the overdraw policy", async () => {
    const s = await sale(dealer.id, "1140");
    const r = await createSalesReturn(admin, { date: TODAY, saleId: s.id, refundAccountId: cashId, items: [{ saleItemId: s.items[0].id, qty: "10" }] }, meta);
    await postSalesReturn(admin, r.id, {}, meta);
    const cash = await prisma.moneyAccount.findUniqueOrThrow({ where: { id: cashId } });
    expect((await accountBalance(prisma, cash.coaId)).toString()).toBe(String(5000 + 1140 - 950));
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("0");
    await ledgersOk();
  });

  it("refuses returns without a posted invoice: draft, reversed, other lines; dates before the invoice", async () => {
    const d = await createSale(admin, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "1" }] }, meta);
    const di = await prisma.saleItem.findFirstOrThrow({ where: { saleId: d.id } });
    expect(code(await createSalesReturn(admin, { date: TODAY, saleId: d.id, items: [{ saleItemId: di.id, qty: "1" }] }, meta).catch((e) => e))).toBe("RETURN_NEEDS_POSTED_INVOICE");
    const s = await sale();
    const other = await sale();
    await expect(createSalesReturn(admin, { date: TODAY, saleId: s.id, items: [{ saleItemId: other.items[0].id, qty: "1" }] }, meta)).rejects.toThrow(/not a line of this invoice/);
    await expect(createSalesReturn(admin, { date: "2026-12-01", saleId: s.id, items: [{ saleItemId: s.items[0].id, qty: "1" }] }, meta)).rejects.toThrow(/before its invoice/);
    await reverseSale(admin, other.id, { date: TODAY, reason: "Wrong customer" }, meta);
    expect(code(await createSalesReturn(admin, { date: TODAY, saleId: other.id, items: [{ saleItemId: other.items[0].id, qty: "1" }] }, meta).catch((e) => e))).toBe("RETURN_NEEDS_POSTED_INVOICE");
    // an invoice with a posted return cannot be reversed
    await postSalesReturn(admin, (await createSalesReturn(admin, { date: TODAY, saleId: s.id, items: [{ saleItemId: s.items[0].id, qty: "1" }] }, meta)).id, {}, meta);
    await expect(reverseSale(admin, s.id, { date: TODAY, reason: "Wrong customer" }, meta)).rejects.toThrow(/has returns/);
  });

  it("the database refuses over-returns, changed costs and changes to posted returns", async () => {
    const s = await sale();
    const r = await createSalesReturn(admin, { date: TODAY, saleId: s.id, items: [{ saleItemId: s.items[0].id, qty: "2" }] }, meta);
    const it = await prisma.salesReturnItem.findFirstOrThrow({ where: { returnId: r.id } });
    await prisma.salesReturnItem.update({ where: { id: it.id }, data: { qty: "11" } });
    await expect(prisma.salesReturn.update({ where: { id: r.id }, data: { status: "POSTED" } })).rejects.toThrow(/DMS_RETURN_EXCEEDS/);
    await prisma.salesReturnItem.update({ where: { id: it.id }, data: { qty: "2", unitCost: "70" } });
    await expect(prisma.salesReturn.update({ where: { id: r.id }, data: { status: "POSTED" } })).rejects.toThrow(/DMS_RETURN_EXCEEDS/);
    await prisma.salesReturnItem.update({ where: { id: it.id }, data: { unitCost: "80", lineTotal: "500" } });
    await prisma.salesReturn.update({ where: { id: r.id }, data: { total: "500" } });
    await expect(prisma.salesReturn.update({ where: { id: r.id }, data: { status: "POSTED" } })).rejects.toThrow(/DMS_RETURN_EXCEEDS/);
    await prisma.salesReturnItem.update({ where: { id: it.id }, data: { lineTotal: "190" } });
    await prisma.salesReturn.update({ where: { id: r.id }, data: { total: "190" } });
    await postSalesReturn(admin, r.id, {}, meta);
    await expect(prisma.salesReturn.update({ where: { id: r.id }, data: { total: "1" } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ownerDb.salesReturn.delete({ where: { id: r.id } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(prisma.salesReturnItem.update({ where: { id: it.id }, data: { qty: "1" } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(deleteSalesReturn(admin, r.id, meta)).rejects.toThrow(/never deleted/);
  });

  it("a back-dated restock is refused and can be posted with today's date", async () => {
    const s = await createSale(admin, { date: "2026-12-10", customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "2" }] }, meta);
    await postSale(admin, s.id, {}, meta);
    const si = await prisma.saleItem.findFirstOrThrow({ where: { saleId: s.id } });
    const r = await createSalesReturn(admin, { date: "2026-12-11", saleId: s.id, items: [{ saleItemId: si.id, qty: "1" }] }, meta);
    await sale(); // a later movement of soap (today)
    expect(code(await postSalesReturn(admin, r.id, {}, meta).catch((e) => e))).toBe("BACKDATED_STOCK_REJECTED");
    const p = await postSalesReturn(admin, r.id, { useTodayDate: true }, meta);
    expect(p.status).toBe("POSTED");
  });
});

describe("Walk-in returns (Q9)", () => {
  it("are refunded through a money account, never credited; the Walk-in balance stays 0", async () => {
    const w = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    const s = await sale(w.id, "1140");
    expect(code(await createSalesReturn(admin, { date: TODAY, saleId: s.id, items: [{ saleItemId: s.items[0].id, qty: "1" }] }, meta).catch((e) => e))).toBe("WALKIN_REFUND_ONLY");
    const sa = await superAdmin();
    const api = await call(returnsPost, "/api/v1/sales-returns", sa, { method: "POST", body: { date: TODAY, saleId: s.id, refundAccountId: null, items: [{ saleItemId: s.items[0].id, qty: "1" }] }, idempotencyKey: "walkin-return-credit" });
    expect(api.status).toBe(422);
    // direct SQL: a draft without a refund account cannot be posted
    const r = await createSalesReturn(admin, { date: TODAY, saleId: s.id, refundAccountId: cashId, items: [{ saleItemId: s.items[0].id, qty: "1" }] }, meta);
    await prisma.salesReturn.update({ where: { id: r.id }, data: { refundAccountId: null } });
    await expect(prisma.salesReturn.update({ where: { id: r.id }, data: { status: "POSTED" } })).rejects.toThrow(/DMS_WALKIN/);
    await prisma.salesReturn.update({ where: { id: r.id }, data: { refundAccountId: cashId } });
    await postSalesReturn(admin, r.id, {}, meta);
    expect((await customerBalance(prisma, w.id)).toString()).toBe("0");
    await ledgersOk();
  });

  it("a refund that would overdraw the account is refused under the Block policy", async () => {
    const w = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    const bankGroup = await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "1120" } });
    const coa = await prisma.chartOfAccount.create({ data: { code: "1129", name: "Empty bank", type: "ASSET", normalBalance: "DEBIT", parentId: bankGroup.id } });
    const bank = await prisma.moneyAccount.create({ data: { name: "Empty bank", kind: "BANK", coaId: coa.id } });
    const s = await sale(w.id, "1140");
    const r = await createSalesReturn(admin, { date: TODAY, saleId: s.id, refundAccountId: bank.id, items: [{ saleItemId: s.items[0].id, qty: "1" }] }, meta);
    expect(code(await postSalesReturn(admin, r.id, {}, meta).catch((e) => e))).toBe("INSUFFICIENT_FUNDS");
    expect((await inv(soap.id)).qtyOnHand.toString()).toBe("90");
  });

  it("permissions: a data-entry user drafts returns but cannot post them", async () => {
    const s = await sale();
    const deo = await userWithRole("DATA_ENTRY_OPERATOR");
    const r = await call(returnsPost, "/api/v1/sales-returns", deo, { method: "POST", body: { date: TODAY, saleId: s.id, items: [{ saleItemId: s.items[0].id, qty: "1" }] }, idempotencyKey: "deo-return-1" });
    expect(r.status).toBe(200);
    const { POST: postRoute } = await import("@/app/api/v1/sales-returns/[id]/post/route");
    const id = (r.json.data as { id: string }).id;
    expect((await call(postRoute, `/api/v1/sales-returns/${id}/post`, deo, { method: "POST", params: { id }, body: {}, idempotencyKey: "deo-return-post" })).status).toBe(403);
  });
});
