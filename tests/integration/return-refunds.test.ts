import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createSale, postSale } from "@/server/modules/sales/service";
import { createSalesReturn, postSalesReturn } from "@/server/modules/sales/returns";
import { createCollection, reverseCollection } from "@/server/modules/sales/collections";
import { createCustomer } from "@/server/modules/customers/service";
import { accountBalance, customerBalance } from "@/server/posting/ledger";
import { saleDues } from "@/server/modules/sales/dues";
import { returnSettlement } from "@/lib/sales-calc";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, fundAccount, makeSellable, meta, receiveStock, superAdmin, TODAY } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

/**
 * Owner's rule (16-12-2026): a sales return first reduces what is still outstanding on its invoice;
 * only the rest may be refunded in money, never more than was collected on the invoice. Walk-in (Q9):
 * always refunded through a money account.
 *
 * Every invoice here: soap 10 × ৳100 = ৳1,000 (cost ৳80), so each unit returned is a ৳100 credit.
 */

let admin: AuthContext;
let cashId: string;
let cashCoa: string;
let dealer: { id: string };
let soap: { id: string };

const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
const code = (e: unknown) => (e as { details?: { code?: string } }).details?.code;
const cash = async () => (await accountBalance(prisma, cashCoa)).toString();
const due = async (saleId: string) => (await saleDues(prisma, { saleIds: [saleId] }))[0].due;
const status = async (saleId: string) => (await prisma.sale.findUniqueOrThrow({ where: { id: saleId } })).paymentStatus;

/** Post an invoice to `customerId`, `paid` received at the sale. */
async function invoice(paid = "0", customerId = dealer.id, roundOff = "0") {
  const s = await createSale(admin, { date: TODAY, customerId, channel: customerId === dealer.id ? "WHOLESALE" : "RETAIL", items: [{ productId: soap.id, qty: "10" }], roundOff }, meta);
  await postSale(admin, s.id, paid !== "0" ? { paidAmount: paid, moneyAccountId: cashId } : {}, meta);
  return prisma.sale.findUniqueOrThrow({ where: { id: s.id }, include: { items: true } });
}

/** Return `qty` units of the invoice's line, asking to refund through cash (or not), and post it. */
async function giveBack(s: { id: string; items: { id: string }[] }, qty: string, refund = true) {
  const r = await createSalesReturn(admin, { date: TODAY, saleId: s.id, refundAccountId: refund ? cashId : null, items: [{ saleItemId: s.items[0].id, qty }] }, meta);
  await postSalesReturn(admin, r.id, {}, meta);
  const p = await prisma.salesReturn.findUniqueOrThrow({ where: { id: r.id } });
  return { total: p.total.toString(), refund: p.refundAmount.toString(), roundOff: p.roundOffAmount.toString(), credit: p.total.minus(p.refundAmount).minus(p.roundOffAmount).toString() };
}

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  const acc = await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } });
  cashId = acc.id;
  cashCoa = acc.coaId;
  await fundAccount(cashId, "5000");
  soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "100" });
  await receiveStock(soap.id, "200", "80");
  dealer = await createCustomer(admin, { name: "Test Dealer", mobile: "01812345678", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "50000" }, meta);
});

describe("settlement split (pure function)", () => {
  const st = (o: Partial<{ grandTotal: string; collected: string; refunded: string; credited: string }> = {}) =>
    ({ grandTotal: "1000", collected: "0", refunded: "0", credited: "0", roundOff: "0", ...o });
  it("unpaid, partly paid and fully paid invoices", () => {
    expect(returnSettlement("300", st(), true).asStrings()).toMatchObject({ refund: "0.00", accountCredit: "300.00" });
    expect(returnSettlement("800", st({ collected: "400" }), true).asStrings()).toMatchObject({ outstanding: "600.00", refund: "200.00", accountCredit: "600.00" });
    expect(returnSettlement("800", st({ collected: "400" }), false).asStrings()).toMatchObject({ refund: "0.00", accountCredit: "800.00" });
    expect(returnSettlement("300", st({ collected: "1000" }), true).asStrings()).toMatchObject({ refund: "300.00", accountCredit: "0.00" });
    // a refund never exceeds what was collected and not yet refunded
    expect(returnSettlement("500", st({ collected: "1000", refunded: "700" }), true).asStrings()).toMatchObject({ refund: "300.00", roundOff: "200.00" });
  });
});

describe("registered customer: unpaid invoice (nothing collected)", () => {
  it("a return smaller than the outstanding amount only reduces it; no money is refunded", async () => {
    const s = await invoice();
    const before = await cash();
    expect(await giveBack(s, "3")).toEqual({ total: "300", refund: "0", roundOff: "0", credit: "300" });
    expect(await cash()).toBe(before);
    expect(await due(s.id)).toBe("700.00");
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("700");
    expect(await status(s.id)).toBe("PARTIAL");
    await ledgersOk();
  });

  it("a return equal to the outstanding amount clears it; no money is refunded", async () => {
    const s = await invoice();
    const before = await cash();
    expect(await giveBack(s, "10")).toEqual({ total: "1000", refund: "0", roundOff: "0", credit: "1000" });
    expect(await cash()).toBe(before);
    expect(await due(s.id)).toBe("0.00");
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("0");
    expect(await status(s.id)).toBe("PAID");
    await ledgersOk();
  });

  it("a return greater than the outstanding amount (after a negative round-off) refunds nothing: nothing was collected", async () => {
    const s = await invoice("0", dealer.id, "-1"); // charged ৳999
    const before = await cash();
    expect(await giveBack(s, "10")).toEqual({ total: "1000", refund: "0", roundOff: "1", credit: "999" });
    expect(await cash()).toBe(before);
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("0"); // no credit the customer never paid
    await ledgersOk();
  });
});

describe("registered customer: partly paid invoice (৳400 collected, ৳600 outstanding)", () => {
  it("smaller than the outstanding amount: no refund, the due falls", async () => {
    const s = await invoice("400");
    const before = await cash();
    expect(await giveBack(s, "3")).toEqual({ total: "300", refund: "0", roundOff: "0", credit: "300" });
    expect(await cash()).toBe(before);
    expect(await due(s.id)).toBe("300.00");
    await ledgersOk();
  });

  it("equal to the outstanding amount: no refund, the invoice is settled", async () => {
    const s = await invoice("400");
    const before = await cash();
    expect(await giveBack(s, "6")).toEqual({ total: "600", refund: "0", roundOff: "0", credit: "600" });
    expect(await cash()).toBe(before);
    expect(await due(s.id)).toBe("0.00");
    expect(await status(s.id)).toBe("PAID");
    await ledgersOk();
  });

  it("greater than the outstanding amount: the outstanding ৳600 is cleared first, only the ৳200 rest is refunded", async () => {
    const s = await invoice("400");
    const before = Number(await cash());
    expect(await giveBack(s, "8")).toEqual({ total: "800", refund: "200", roundOff: "0", credit: "600" });
    expect(Number(await cash())).toBe(before - 200);
    expect(await due(s.id)).toBe("0.00");
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("0");
    // a later return of the remaining 2 units refunds them: still within the ৳400 collected
    expect(await giveBack(s, "2")).toEqual({ total: "200", refund: "200", roundOff: "0", credit: "0" });
    expect(Number(await cash())).toBe(before - 400);
    await ledgersOk();
  });

  it("without a refund account the rest stays on the customer's account as credit", async () => {
    const s = await invoice("400");
    expect(await giveBack(s, "8", false)).toEqual({ total: "800", refund: "0", roundOff: "0", credit: "800" });
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("-200");
    await ledgersOk();
  });
});

describe("registered customer: fully paid invoice (nothing outstanding)", () => {
  it("smaller than the amount collected: refunded in full", async () => {
    const s = await invoice("1000");
    const before = Number(await cash());
    expect(await giveBack(s, "3")).toEqual({ total: "300", refund: "300", roundOff: "0", credit: "0" });
    expect(Number(await cash())).toBe(before - 300);
    expect(await due(s.id)).toBe("0.00");
    await ledgersOk();
  });

  it("equal to the amount collected: the whole invoice is refunded", async () => {
    const s = await invoice("1000");
    const before = Number(await cash());
    expect(await giveBack(s, "10")).toEqual({ total: "1000", refund: "1000", roundOff: "0", credit: "0" });
    expect(Number(await cash())).toBe(before - 1000);
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("0");
    await ledgersOk();
  });

  it("greater than the amount collected (after a negative round-off): the refund stops at what was collected", async () => {
    const s = await invoice("999", dealer.id, "-1"); // charged and collected ৳999
    const before = Number(await cash());
    expect(await giveBack(s, "10")).toEqual({ total: "1000", refund: "999", roundOff: "1", credit: "0" });
    expect(Number(await cash())).toBe(before - 999);
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("0");
    await ledgersOk();
  });

  it("paid by a later collection: the refund relies on it, so that collection can no longer be reversed", async () => {
    const s = await invoice();
    const c = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "1000", saleIds: [s.id] }, meta);
    expect(await giveBack(s, "4")).toEqual({ total: "400", refund: "400", roundOff: "0", credit: "0" });
    expect(code(await reverseCollection(admin, c.id, { date: TODAY, reason: "Cheque bounced" }, meta).catch((e) => e))).toBe("COLLECTION_FUNDS_REFUND");
    // the database refuses it too
    await expect(prisma.$transaction(async (tx) => {
      await tx.salesPayment.update({ where: { id: c.id }, data: { status: "REVERSED" } });
    })).rejects.toThrow(/DMS_ALLOCATION_INVALID/);
    await ledgersOk();
  });

  it("a collection whose invoice had only account-credited returns can still be reversed", async () => {
    const s = await invoice();
    const c = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "500", saleIds: [s.id] }, meta);
    expect(await giveBack(s, "3")).toEqual({ total: "300", refund: "0", roundOff: "0", credit: "300" });
    await reverseCollection(admin, c.id, { date: TODAY, reason: "Cheque bounced" }, meta);
    expect(await due(s.id)).toBe("700.00");
    await ledgersOk();
  });
});

describe("the database enforces the split", () => {
  it("refuses a return posted with a money refund on an unpaid invoice, or with the split altered", async () => {
    const s = await invoice("400");
    const r = await createSalesReturn(admin, { date: TODAY, saleId: s.id, refundAccountId: cashId, items: [{ saleItemId: s.items[0].id, qty: "8" }] }, meta);
    for (const data of [{ refundAmount: "800" }, { refundAmount: "0" }, { refundAmount: "300" }, { refundAmount: "200", roundOffAmount: "1" }]) {
      await expect(prisma.salesReturn.update({ where: { id: r.id }, data: { status: "POSTED", returnNo: "SR-TAMPER", ...data } })).rejects.toThrow(/DMS_RETURN_INVALID/);
    }
    // a refund needs a refund account
    await expect(prisma.salesReturn.update({ where: { id: r.id }, data: { refundAccountId: null, refundAmount: "1" } })).rejects.toThrow(/sr_settlement_parts/);
    const p = await postSalesReturn(admin, r.id, {}, meta);
    expect(p.status).toBe("POSTED");
    await ledgersOk();
  });
});

describe("Walk-in Customer (Q9 unchanged)", () => {
  it("is always refunded in full through the money account; never credited", async () => {
    const w = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    const s = await invoice("1000", w.id);
    const before = Number(await cash());
    expect(await giveBack(s, "3")).toEqual({ total: "300", refund: "300", roundOff: "0", credit: "0" });
    expect(await giveBack(s, "7")).toEqual({ total: "700", refund: "700", roundOff: "0", credit: "0" });
    expect(Number(await cash())).toBe(before - 1000);
    expect((await customerBalance(prisma, w.id)).toString()).toBe("0");
    expect(code(await createSalesReturn(admin, { date: TODAY, saleId: s.id, items: [{ saleItemId: s.items[0].id, qty: "1" }] }, meta).catch((e) => e))).toBe("WALKIN_REFUND_ONLY");
    await ledgersOk();
  });

  it("after a negative round-off, the refund is what the customer paid; the rest reverses the round-off", async () => {
    const w = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    const s = await invoice("999", w.id, "-1");
    expect(await giveBack(s, "10")).toEqual({ total: "1000", refund: "999", roundOff: "1", credit: "0" });
    expect((await customerBalance(prisma, w.id)).toString()).toBe("0");
    await ledgersOk();
  });
});
