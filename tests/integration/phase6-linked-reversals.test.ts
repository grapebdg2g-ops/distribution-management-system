/**
 * Phase 6 Step 2 (OD-43; migration 20261224000000_phase6_linked_reversals): a reversal entry of a Phase 2 – 4
 * document is accepted only together with the reversal of that document, and the other way round. Every attack
 * is made with the application's own database role and write key, bypassing only the services.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx, type Tx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { runChecks } from "../../scripts/verify-ledgers";
import { postJournal, reverseJournal } from "@/server/posting/journal";
import { createPurchase, postPurchase, recordSupplierPayment, reversePurchase, reverseSupplierPayment } from "@/server/modules/purchases/service";
import { createPurchaseReturn, postPurchaseReturn } from "@/server/modules/purchases/returns";
import { createAdjustment, decideAdjustment, submitAdjustment } from "@/server/modules/stock/service";
import { createSale, postSale, reverseSale } from "@/server/modules/sales/service";
import { createCollection, reverseCollection } from "@/server/modules/sales/collections";
import { createSalesReturn, postSalesReturn } from "@/server/modules/sales/returns";
import { recordExpenseIncome } from "@/server/modules/accounting/expenses";
import { createVoucher, postVoucher } from "@/server/modules/accounting/vouchers";
import { reverseDocument } from "@/server/modules/accounting/reversals";
import { submitImport, uploadImport } from "@/server/modules/imports/service";
import { decide } from "@/server/modules/approvals/decide";
import { freshDb, fundAccount, makeSellable, meta, receiveStock, superAdmin, TODAY, userWithRole } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

const MIGRATION = "prisma/migrations/20261224000000_phase6_linked_reversals/migration.sql";
const CHECK = "Every reversal of a Phase 2 – 4 entry belongs to its reversed document, and nothing is reversed without its entry; guards in place";
const REFUSED = /DMS_REVERSAL_INVALID/;

let admin: AuthContext, maker: AuthContext, accountant: AuthContext;
let cashId: string, customerId: string, supplierId: string, soapId: string;

const KINDS = ["purchase", "supplierPayment", "sale", "collection", "voucher", "expense", "income", "opening", "purchaseReturn", "salesReturn", "adjustment", "openingStock"] as const;
type Kind = (typeof KINDS)[number];
const je = {} as Record<Kind, string>;
const doc = {} as Record<Kind, string>;

const entry = (tx: Tx, id: string, reason = "raw") => reverseJournal(tx, id, { date: TODAY, reason, userId: admin.user.id });
const status = async (id: string) => (await prisma.journalEntry.findUniqueOrThrow({ where: { id } })).status;
const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
const checkResult = async () => (await runChecks(process.env.DATABASE_URL!)).find((r) => r.name === CHECK)!;

async function importOpening(type: string, csv: string) {
  const job = await uploadImport(admin, { type, fileName: `${type}.csv`, date: "2026-07-01", buf: Buffer.from(csv) }, meta);
  await submitImport(admin, job.id, meta);
  const req = await prisma.approvalRequest.findFirstOrThrow({ where: { entity: "ImportJob", entityId: job.id, status: "PENDING" } });
  await decide(accountant, req.id, "APPROVED", null, meta);
  return (await prisma.journalEntry.findFirstOrThrow({ where: { source: "OPENING_BALANCE", sourceId: job.id } })).id;
}

const make = {
  purchase: async () => {
    const p = await createPurchase(admin, { date: TODAY, supplierId, items: [{ productId: soapId, qty: "10", rate: "50" }], costs: [] }, meta);
    await postPurchase(admin, p.id, {}, meta);
    return p.id;
  },
  sale: async (paid?: string) => {
    const s = await createSale(admin, { date: TODAY, customerId, channel: "WHOLESALE", items: [{ productId: soapId, qty: "2" }] }, meta);
    await postSale(admin, s.id, paid ? { paidAmount: paid, moneyAccountId: cashId } : {}, meta);
    return s.id;
  },
  collection: async (amount = "150") => (await createCollection(admin, { date: TODAY, customerId, moneyAccountId: cashId, amount }, meta)).id,
  supplierPayment: async () => (await recordSupplierPayment(admin, { supplierId, date: TODAY, moneyAccountId: cashId, amount: "120" }, meta)).id,
  voucher: async () => {
    const acc = async (systemKey: string) => (await prisma.chartOfAccount.findFirstOrThrow({ where: { systemKey: systemKey as never } })).id;
    const v = await createVoucher(accountant, { type: "PAYMENT", date: TODAY, narration: "Owner drawings", lines: [
      { accountId: await acc("DRAWINGS"), debit: "70", credit: "0" }, { accountId: await acc("CASH"), debit: "0", credit: "70" }] }, meta);
    await postVoucher(accountant, v.id, {}, meta);
    return v.id;
  },
  expense: async () => (await recordExpenseIncome(accountant, "EXPENSE", { date: TODAY, categoryId: (await prisma.expenseCategory.findFirstOrThrow({ where: { isActive: true } })).id, moneyAccountId: cashId, amount: "60" }, meta)).id,
  income: async () => (await recordExpenseIncome(accountant, "INCOME", { date: TODAY, categoryId: (await prisma.incomeCategory.findFirstOrThrow({ where: { isActive: true } })).id, moneyAccountId: cashId, amount: "80" }, meta)).id,
};
const entryOf = async (table: string, id: string) =>
  (await prisma.$queryRawUnsafe<{ je: string }[]>(`SELECT "journalEntryId" je FROM "${table}" WHERE "id" = $1`, id))[0].je;

beforeAll(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  maker = (await userWithRole("DATA_ENTRY_OPERATOR")).auth;
  accountant = (await userWithRole("ACCOUNTANT")).auth;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "40000");
  const soap = await makeSellable({ name: "Soap", wholesale: "100", retail: "120" });
  soapId = soap.id;
  supplierId = (await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01711111111" } })).id;
  customerId = (await prisma.customer.create({ data: { code: "C1", name: "Rahim Store", mobile: "01811111111", type: "WHOLESALE", defaultTier: "WHOLESALE", creditLimit: "100000" } })).id;

  je.openingStock = await importOpening("OPENING_STOCK", `Product Code,Quantity,Unit Cost\n${soap.code},10,50\n`);
  je.opening = await importOpening("CUSTOMER_OPENING_BALANCES", "Customer Code,Amount\nC1,500\n");
  await receiveStock(soapId, "100", "50");

  const returned = await make.purchase();
  const pLine = await prisma.purchaseItem.findFirstOrThrow({ where: { purchaseId: returned } });
  doc.purchaseReturn = (await createPurchaseReturn(admin, { purchaseId: returned, date: TODAY, reason: "Damaged", items: [{ purchaseItemId: pLine.id, qty: "1" }] }, meta)).id;
  await postPurchaseReturn(admin, doc.purchaseReturn, meta);
  const sold = await make.sale();
  const sLine = await prisma.saleItem.findFirstOrThrow({ where: { saleId: sold } });
  doc.salesReturn = (await createSalesReturn(admin, { saleId: sold, date: TODAY, reason: "Not needed", items: [{ saleItemId: sLine.id, qty: "1" }] }, meta)).id;
  await postSalesReturn(admin, doc.salesReturn, {}, meta);
  doc.adjustment = (await createAdjustment(maker, { date: TODAY, reason: "CORRECTION", items: [{ productId: soapId, qty: "-1" }] }, meta)).id;
  await submitAdjustment(maker, doc.adjustment, meta);
  await decideAdjustment(admin, doc.adjustment, "APPROVED", null, meta);

  for (const k of ["purchase", "sale", "collection", "supplierPayment", "voucher", "expense", "income"] as const) doc[k] = await make[k]();
  const table = { purchase: "purchases", supplierPayment: "purchase_payments", sale: "sales", collection: "sales_payments", voucher: "transactions",
    expense: "expenses", income: "incomes", purchaseReturn: "purchase_returns", salesReturn: "sales_returns", adjustment: "stock_adjustments" } as const;
  for (const [k, t] of Object.entries(table)) je[k as Kind] = await entryOf(t, doc[k as Kind]);
}, 120000);

describe("a reversal entry without its document", () => {
  it.each(KINDS)("is refused for: %s", async (kind) => {
    await expect(withTx((tx) => entry(tx, je[kind]))).rejects.toThrow(REFUSED);
    expect(await status(je[kind])).toBe("POSTED");
    expect(await prisma.journalEntry.count({ where: { reversalOfId: je[kind] } })).toBe(0);
  });

  it("is refused also when the original is left POSTED", async () => {
    await expect(withTx(async (tx) => {
      const o = await tx.journalEntry.findUniqueOrThrow({ where: { id: je.collection }, include: { lines: true } });
      await postJournal(tx, { date: TODAY, source: "REVERSAL", sourceId: o.id, narration: "raw", userId: admin.user.id, reversalOfId: o.id,
        lines: o.lines.map((l) => ({ account: { id: l.accountId }, debit: l.credit.toString(), credit: l.debit.toString(), customerId: l.customerId })) });
    })).rejects.toThrow(REFUSED);
  });

  it("cannot hide behind another source, and a REVERSAL names what it reverses", async () => {
    const o = await prisma.journalEntry.findUniqueOrThrow({ where: { id: je.collection }, include: { lines: true } });
    const lines = o.lines.map((l) => ({ account: { id: l.accountId }, debit: l.credit.toString(), credit: l.debit.toString(), customerId: l.customerId }));
    for (const x of [{ source: "OPENING_BALANCE", reversalOfId: o.id }, { source: "CUSTOMER_COLLECTION", reversalOfId: o.id }, { source: "REVERSAL", reversalOfId: null }] as const) {
      await expect(withTx((tx) => postJournal(tx, { date: TODAY, sourceId: `raw-${x.source}`, narration: "raw", userId: admin.user.id, lines, ...x }))).rejects.toThrow(REFUSED);
    }
  });

  it("is refused for an entry of a Phase 2 – 4 source that has no document at all", async () => {
    const e = await withTx((tx) => postJournal(tx, { date: TODAY, source: "CUSTOMER_COLLECTION", sourceId: "no-doc", narration: "no document", userId: admin.user.id,
      lines: [{ account: { key: "CASH" }, debit: "10" }, { account: { key: "AR" }, credit: "10", customerId }] })).catch((x) => x);
    // Whether the entry itself can be made is not this step's rule; its reversal cannot.
    if (e instanceof Error) return expect(e.message).toMatch(/DMS_/);
    await expect(withTx((tx) => entry(tx, e.id))).rejects.toThrow(REFUSED);
  });

  it("names a voucher reversed by another entry, a date before the original, or an opening figure left standing", async () => {
    await expect(withTx(async (tx) => {
      const r = await entry(tx, je.expense);
      await tx.voucher.update({ where: { id: doc.voucher }, data: { status: "REVERSED", reversalEntryId: r.id, reversedAt: new Date(), reversedById: admin.user.id, reversalReason: "raw" } });
    })).rejects.toThrow(REFUSED);
    await expect(withTx(async (tx) => {
      const o = await tx.journalEntry.findUniqueOrThrow({ where: { id: je.supplierPayment }, include: { lines: true } });
      await postJournal(tx, { date: "2026-12-01", source: "REVERSAL", sourceId: o.id, narration: "raw", userId: admin.user.id, reversalOfId: o.id,
        lines: o.lines.map((l) => ({ account: { id: l.accountId }, debit: l.credit.toString(), credit: l.debit.toString(), supplierId: l.supplierId })) });
      await tx.journalEntry.update({ where: { id: o.id }, data: { status: "REVERSED" } });
      await tx.purchasePayment.update({ where: { id: doc.supplierPayment }, data: { status: "REVERSED" } });
    })).rejects.toThrow(/before/);
    await expect(withTx((tx) => entry(tx, je.opening))).rejects.toThrow(/opening balance/);
  });
});

describe("a document or an entry marked reversed without a reversal entry", () => {
  it("is refused for the entry itself, whatever its source", async () => {
    for (const k of KINDS) {
      await expect(prisma.journalEntry.update({ where: { id: je[k] }, data: { status: "REVERSED" } }), k).rejects.toThrow(REFUSED);
    }
  });

  it("is refused for a collection, an invoice, a purchase and a supplier payment", async () => {
    await expect(prisma.salesPayment.update({ where: { id: doc.collection }, data: { status: "REVERSED" } })).rejects.toThrow(REFUSED);
    const sale = await make.sale(); // no collection is allocated to it: that has a rule of its own
    const saleJe = await entryOf("sales", sale);
    await expect(prisma.sale.update({ where: { id: sale }, data: { status: "REVERSED" } })).rejects.toThrow(REFUSED);
    for (const [t, d, e] of [["purchases", doc.purchase, je.purchase], ["purchase_payments", doc.supplierPayment, je.supplierPayment], ["sales_payments", doc.collection, je.collection], ["sales", sale, saleJe]]) {
      await expect(withTx(async (tx) => {
        await tx.journalEntry.update({ where: { id: e }, data: { status: "REVERSED" } });
        await tx.$executeRawUnsafe(`UPDATE "${t}" SET "status" = 'REVERSED' WHERE "id" = $1`, d);
      }), t).rejects.toThrow(REFUSED);
    }
  });
});

describe("the application's own reversals still work", () => {
  it("reverses every kind of document and db:verify stays clean", async () => {
    await ledgersOk();
    const paidSale = await make.sale("200");
    const v = { date: TODAY, reason: "Entered twice" };
    await reverseSale(admin, paidSale, v, meta); // invoice and its payment at sale, in one transaction
    expect((await prisma.salesPayment.findFirstOrThrow({ where: { atSaleId: paidSale } })).status).toBe("REVERSED");
    await reversePurchase(admin, await make.purchase(), v, meta);
    await reverseSupplierPayment(admin, doc.supplierPayment, v, meta);
    await reverseCollection(admin, doc.collection, v, meta);
    for (const [kind, id] of [["Voucher", doc.voucher], ["Expense", doc.expense], ["Income", doc.income], ["JournalEntry", je.opening]] as const) {
      expect((await reverseDocument(accountant, kind, id, { reason: "Entered twice" }, meta)).status).toBe("REVERSED");
    }
    for (const k of ["supplierPayment", "collection", "voucher", "expense", "income", "opening"] as const) expect(await status(je[k]), k).toBe("REVERSED");
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).openingBalanceDate).toBeNull();
    await ledgersOk();
  });
});

describe("db:verify and the upgrade", () => {
  // An unlinked reversal can now be made only by switching the guards off, as the owner of the tables.
  const damage = (guards: "off" | "on") => ownerDb.$transaction(async (tx) => {
    for (const t of ["jes_reversal_linked", "jes_reversed_has_reversal"]) await tx.$executeRawUnsafe(`ALTER TABLE "journal_entries" ${guards === "off" ? "DISABLE" : "ENABLE"} TRIGGER "${t}"`);
  });

  it("names a missing guard and an unlinked reversal, and the migration stops on it without changing anything", async () => {
    const id = await make.collection("33");
    const target = await entryOf("sales_payments", id);
    await damage("off");
    expect((await checkResult()).problems.join("\n")).toMatch(/trigger jes_reversal_linked on journal_entries is missing or disabled/);
    await withTx((tx) => entry(tx, target));
    await damage("on");
    const no = (await prisma.journalEntry.findUniqueOrThrow({ where: { id: target } })).entryNo;
    const r = await checkResult();
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toContain(no);

    // OD-43 (a): the same data met by the migration. Run in a transaction that is rolled back whatever happens.
    const before = await prisma.journalEntry.count();
    await expect(ownerDb.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`DROP FUNCTION dms_check_reversal_linked, dms_unlinked_reversals, dms_reversal_problem CASCADE`);
      await tx.$executeRawUnsafe(readFileSync(MIGRATION, "utf8"));
      throw new Error("NOT_STOPPED");
    })).rejects.toThrow(new RegExp(`DMS_UNLINKED_REVERSAL[\\s\\S]*${no}`));
    expect(await prisma.journalEntry.count()).toBe(before);
    expect((await checkResult()).problems.join("\n")).not.toMatch(/missing or disabled/);
  });
});
