import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createSale, postSale, reverseSale } from "@/server/modules/sales/service";
import { allocateCustomerCredit, createCollection, customerCollectionState, getCollection, reverseCollection } from "@/server/modules/sales/collections";
import { createCustomer } from "@/server/modules/customers/service";
import { customerBalance, accountBalance } from "@/server/posting/ledger";
import { saleDues } from "@/server/modules/sales/dues";
import { runChecks } from "../../scripts/verify-ledgers";
import { POST as collectionsPost } from "@/app/api/v1/collections/route";
import { POST as collectionReverseRoute } from "@/app/api/v1/collections/[id]/reverse/route";
import { freshDb, fundAccount, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithRole } from "../helpers";
import { call } from "../http";
import type { AuthContext } from "@/server/auth/session";

let admin: AuthContext;
let cashId: string;
let dealer: { id: string };
let soap: { id: string };

const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
const due = async (saleId: string) => (await saleDues(prisma, { saleIds: [saleId] }))[0].due;
const code = (e: unknown) => (e as { details?: { code?: string } }).details?.code;

async function invoice(qty: string, date = TODAY) {
  const s = await createSale(admin, { date, customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty }] }, meta);
  await postSale(admin, s.id, {}, meta);
  return s.id;
}

beforeEach(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "110" });
  await receiveStock(soap.id, "100", "80");
  dealer = await createCustomer(admin, { name: "Karim Traders", mobile: "01812345678", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "50000" }, meta);
});

describe("collections", () => {
  it("allocates oldest first; the remainder stays as the customer's credit (advance)", async () => {
    const a = await invoice("3", "2026-12-10"); // 300
    const b = await invoice("5"); // 500
    const r = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "1000" }, meta);
    expect([r.allocated, r.credit]).toEqual(["800.00", "200.00"]);
    expect([await due(a), await due(b)]).toEqual(["0.00", "0.00"]);
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: a } })).paymentStatus).toBe("PAID");
    expect((await customerBalance(prisma, dealer.id)).toString()).toBe("-200");
    expect((await customerCollectionState(dealer.id)).credit).toBe("200.00");
    const je = await prisma.journalEntry.findFirstOrThrow({ where: { source: "CUSTOMER_COLLECTION" }, include: { lines: { include: { account: true } } } });
    expect(je.lines.map((l) => [l.account.systemKey, l.debit.toString(), l.credit.toString()]).sort()).toEqual([["AR", "0", "1000"], ["CASH", "1000", "0"]]);
    await ledgersOk();
  });

  it("allocates to chosen invoices first, or only to them", async () => {
    const a = await invoice("3", "2026-12-10");
    const b = await invoice("5");
    await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "400", saleIds: [b] }, meta);
    expect([await due(a), await due(b)]).toEqual(["300.00", "100.00"]);
    const r = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "500", saleIds: [b], onlyChosen: true, reference: "chq 1" }, meta);
    expect([r.allocated, r.credit]).toEqual(["100.00", "400.00"]);
    expect(await due(a)).toBe("300.00");
    // the credit is applied later to the open invoice: no money moves, no journal
    const journals = await prisma.journalEntry.count();
    const c = await allocateCustomerCredit(admin, dealer.id, {}, meta);
    expect(c.allocations.map((x) => x.amount)).toEqual(["300.00"]);
    expect(await due(a)).toBe("0.00");
    expect(await prisma.journalEntry.count()).toBe(journals);
    expect((await customerCollectionState(dealer.id)).credit).toBe("100.00");
    expect(await prisma.auditLog.count({ where: { action: "ALLOCATE_CREDIT", entityId: dealer.id } })).toBe(1);
    // a new invoice takes the remaining credit when applied
    const d = await invoice("1");
    await allocateCustomerCredit(admin, dealer.id, { saleIds: [d] }, meta);
    expect(await due(d)).toBe("0.00");
    await expect(allocateCustomerCredit(admin, dealer.id, {}, meta)).rejects.toThrow(/no unallocated/);
    await ledgersOk();
  });

  it("refuses an invoice of another customer or one already paid", async () => {
    const other = await createCustomer(admin, { name: "Other", mobile: "01812345679", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "50000" }, meta);
    const a = await invoice("1");
    await expect(createCollection(admin, { date: TODAY, customerId: other.id, moneyAccountId: cashId, amount: "100", saleIds: [a] }, meta)).rejects.toThrow(/another customer/);
    await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "100" }, meta);
    await expect(createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "50", saleIds: [a], onlyChosen: true }, meta)).rejects.toThrow(/not an open invoice/);
  });

  it("warns about a likely duplicate and records it only when confirmed", async () => {
    await invoice("5");
    const body = { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "200", reference: "bKash 7788" };
    await createCollection(admin, body, meta);
    const e = await createCollection(admin, body, meta).catch((x) => x);
    expect(code(e)).toBe("DUPLICATE_COLLECTION");
    await createCollection(admin, { ...body, confirmDuplicate: true }, meta);
    expect(await prisma.salesPayment.count()).toBe(2);
  });

  it("the Walk-in Customer has no collections (Q9), in the service, the API and the database", async () => {
    const w = await prisma.customer.findFirstOrThrow({ where: { isWalkIn: true } });
    expect(code(await createCollection(admin, { date: TODAY, customerId: w.id, moneyAccountId: cashId, amount: "100" }, meta).catch((x) => x))).toBe("WALKIN_NO_COLLECTION");
    const sa = await superAdmin();
    const r = await call(collectionsPost, "/api/v1/collections", sa, { method: "POST", body: { date: TODAY, customerId: w.id, moneyAccountId: cashId, amount: "100" }, idempotencyKey: "walkin-collect" });
    expect(r.status).toBe(422);
    // direct SQL: a stand-alone walk-in payment is refused at commit
    const je = await prisma.journalEntry.findFirstOrThrow();
    await expect(prisma.salesPayment.create({ data: { receiptNo: "MR-X", date: new Date(), customerId: w.id, moneyAccountId: cashId, amount: "100", journalEntryId: je.id, createdById: admin.user.id } })).rejects.toThrow(/DMS_WALKIN/);
  });

  it("reversal needs sales:APPROVE, releases the allocations and takes the money back out (overdraw policy)", async () => {
    const a = await invoice("5");
    const r = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "500" }, meta);
    expect(await due(a)).toBe("0.00");
    const acc = await userWithRole("ACCOUNTANT");
    const api = await call(collectionReverseRoute, `/api/v1/collections/${r.id}/reverse`, acc, { method: "POST", params: { id: r.id }, body: { date: TODAY, reason: "Cheque bounced" }, idempotencyKey: "rev-coll-1" });
    expect(api.status).toBe(403);
    // the money was spent meanwhile: the reversal would overdraw cash and is refused under Block
    const cash = await prisma.moneyAccount.findUniqueOrThrow({ where: { id: cashId } });
    expect((await accountBalance(prisma, cash.coaId)).toString()).toBe("500");
    const { withTx } = await import("@/server/db");
    const { postJournal } = await import("@/server/posting/journal");
    await withTx((tx) => postJournal(tx, { date: TODAY, source: "OPENING_BALANCE", narration: "Spent", userId: admin.user.id, lines: [{ account: { key: "OPENING_EQUITY" }, debit: "300" }, { account: { id: cash.coaId }, credit: "300" }] }));
    expect(code(await reverseCollection(admin, r.id, { date: TODAY, reason: "Cheque bounced" }, meta).catch((x) => x))).toBe("INSUFFICIENT_FUNDS");
    await fundAccount(cashId, "1000", "2026-12-01");
    await reverseCollection(admin, r.id, { date: TODAY, reason: "Cheque bounced" }, meta);
    expect(await due(a)).toBe("500.00");
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: a } })).paymentStatus).toBe("UNPAID");
    expect((await getCollection(r.id)).status).toBe("REVERSED");
    await expect(reverseCollection(admin, r.id, { date: TODAY, reason: "Again please" }, meta)).rejects.toThrow(/already reversed/);
    expect(await prisma.auditLog.count({ where: { entityId: r.id, action: "REVERSE" } })).toBe(1);
    // allocation rows stay as history and cannot be changed
    const al = await prisma.salesPaymentAllocation.findFirstOrThrow({ where: { paymentId: r.id } });
    await expect(prisma.salesPaymentAllocation.update({ where: { paymentId_saleId: { paymentId: al.paymentId, saleId: al.saleId } }, data: { amount: "1" } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await ledgersOk();
  });

  it("a payment at sale is not reversed as a collection, and a later collection blocks reversing its invoice", async () => {
    const s = await createSale(admin, { date: TODAY, customerId: dealer.id, channel: "WHOLESALE", items: [{ productId: soap.id, qty: "5" }] }, meta);
    await postSale(admin, s.id, { paidAmount: "200", moneyAccountId: cashId }, meta);
    const atSale = await prisma.salesPayment.findFirstOrThrow({ where: { atSaleId: s.id } });
    await expect(reverseCollection(admin, atSale.id, { date: TODAY, reason: "Wrong one" }, meta)).rejects.toThrow(/payment at sale/);
    await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "100" }, meta);
    await expect(reverseSale(admin, s.id, { date: TODAY, reason: "Wrong customer" }, meta)).rejects.toThrow(/later collection/);
  });

  it("the database refuses over-allocation", async () => {
    const a = await invoice("1"); // 100
    const r = await createCollection(admin, { date: TODAY, customerId: dealer.id, moneyAccountId: cashId, amount: "300" }, meta);
    const b = await invoice("1");
    // payment has 200 left, but the invoice only 100
    await expect(prisma.salesPaymentAllocation.create({ data: { paymentId: r.id, saleId: b, amount: "150" } })).rejects.toThrow(/DMS_/);
    expect(a).toBeTruthy();
  });

  it("refuses a future collection date", async () => {
    await expect(createCollection(admin, { date: "2099-01-01", customerId: dealer.id, moneyAccountId: cashId, amount: "1" }, meta)).rejects.toThrow();
  });
});
