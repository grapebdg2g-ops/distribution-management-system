import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { postJournal, reverseJournal } from "@/server/posting/journal";
import { nextDocNumber } from "@/server/posting/numbering";
import { accountBalance, customerBalance, supplierBalance, trialBalanceTotals } from "@/server/posting/ledger";
import { systemAccount } from "@/server/posting/accounts";
import { freshDb, superAdmin } from "../helpers";

let userId: string;
let customerId: string;
let supplierId: string;

beforeAll(async () => {
  await freshDb();
  userId = (await superAdmin()).user.id;
  customerId = (await prisma.customer.create({ data: { code: "C001", name: "Rahim Store", mobile: "01711111111", type: "RETAIL", defaultTier: "RETAIL" } })).id;
  supplierId = (await prisma.supplier.create({ data: { code: "S001", companyName: "Karim Traders", mobile: "01811111111" } })).id;
});

describe("posting engine — journals", () => {
  it("posts a balanced entry with a gap-free number", async () => {
    const e = await withTx((tx) =>
      postJournal(tx, {
        date: "2026-12-01", source: "OPENING_BALANCE", narration: "Owner capital", userId,
        lines: [{ account: { key: "CASH" }, debit: "50000" }, { account: { key: "CAPITAL" }, credit: "50000" }],
      }),
    );
    expect(e.entryNo).toBe("JE-2627-000001");
    expect(e.totalDebit.toString()).toBe("50000");
    const cash = await systemAccount(prisma, "CASH");
    expect((await accountBalance(prisma, cash.id)).toFixed(2)).toBe("50000.00");
  });

  it("refuses unbalanced input before touching the database", async () => {
    await expect(
      withTx((tx) =>
        postJournal(tx, {
          date: "2026-12-01", source: "VOUCHER", narration: "Bad", userId,
          lines: [{ account: { key: "CASH" }, debit: "100" }, { account: { key: "CAPITAL" }, credit: "99.99" }],
        }),
      ),
    ).rejects.toMatchObject({ code: "UNBALANCED_JOURNAL" });
  });

  it("rounds to paisa and still balances", async () => {
    const e = await withTx((tx) =>
      postJournal(tx, {
        date: "2026-12-02", source: "VOUCHER", narration: "Rounding", userId,
        lines: [
          { account: { key: "CASH" }, debit: "10.005" },
          { account: { key: "CAPITAL" }, credit: "10.005" },
        ],
      }),
    );
    expect(e.totalDebit.toString()).toBe("10.01");
  });

  it("requires a party on AR / AP control accounts", async () => {
    await expect(
      withTx((tx) =>
        postJournal(tx, {
          date: "2026-12-02", source: "OPENING_BALANCE", narration: "AR without customer", userId,
          lines: [{ account: { key: "AR" }, debit: "100" }, { account: { key: "OPENING_EQUITY" }, credit: "100" }],
        }),
      ),
    ).rejects.toThrow(/requires a customer/);
  });

  it("derives customer and supplier balances from the ledger, including advances", async () => {
    await withTx(async (tx) => {
      // Opening due from customer 1,500; supplier payable 8,000
      await postJournal(tx, {
        date: "2026-12-03", source: "OPENING_BALANCE", sourceId: `cust-${customerId}`, narration: "Customer opening", userId,
        lines: [{ account: { key: "AR" }, debit: "1500", customerId }, { account: { key: "OPENING_EQUITY" }, credit: "1500" }],
      });
      await postJournal(tx, {
        date: "2026-12-03", source: "OPENING_BALANCE", sourceId: `sup-${supplierId}`, narration: "Supplier opening", userId,
        lines: [{ account: { key: "OPENING_EQUITY" }, debit: "8000" }, { account: { key: "AP" }, credit: "8000", supplierId }],
      });
      // Customer overpays: collection 2,000 → 500 advance (credit balance)
      await postJournal(tx, {
        date: "2026-12-04", source: "CUSTOMER_COLLECTION", sourceId: "mr-1", narration: "Collection", userId,
        lines: [{ account: { key: "CASH" }, debit: "2000" }, { account: { key: "AR" }, credit: "2000", customerId }],
      });
    });
    expect((await customerBalance(prisma, customerId)).toFixed(2)).toBe("-500.00");
    expect((await supplierBalance(prisma, supplierId)).toFixed(2)).toBe("8000.00");
  });

  it("reverses an entry with equal & opposite lines and never deletes it", async () => {
    const cash = await prisma.moneyAccount.findFirstOrThrow({ where: { coa: { systemKey: "CASH" } } });
    const e = await withTx(async (tx) => {
      const je = await postJournal(tx, {
        date: "2026-12-05", source: "SUPPLIER_PAYMENT", sourceId: "sp-1", narration: "Paid supplier", userId,
        lines: [{ account: { key: "AP" }, debit: "3000", supplierId }, { account: { key: "CASH" }, credit: "3000" }],
      });
      await tx.purchasePayment.create({ data: { id: "sp-1", paymentNo: "SP-T-1", supplierId, moneyAccountId: cash.id, date: new Date("2026-12-05T00:00:00Z"), amount: "3000", journalEntryId: je.id, createdById: userId } });
      return je;
    });
    expect((await supplierBalance(prisma, supplierId)).toFixed(2)).toBe("5000.00");
    const r = await withTx(async (tx) => {
      const rev = await reverseJournal(tx, e.id, { date: "2026-12-06", reason: "Cheque bounced", userId });
      await tx.purchasePayment.update({ where: { id: "sp-1" }, data: { status: "REVERSED" } }); // together with its document (Phase 6 Step 2)
      return rev;
    });
    expect(r.reversalOfId).toBe(e.id);
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: e.id } })).status).toBe("REVERSED");
    expect((await supplierBalance(prisma, supplierId)).toFixed(2)).toBe("8000.00");
    await expect(withTx((tx) => reverseJournal(tx, e.id, { date: "2026-12-06", reason: "again", userId }))).rejects.toThrow(/already reversed/);
    await expect(withTx((tx) => reverseJournal(tx, r.id, { date: "2026-12-06", reason: "x", userId }))).rejects.toThrow(/cannot itself be reversed/);
    const audit = await prisma.auditLog.findFirst({ where: { action: "REVERSE", entityId: e.id } });
    expect(audit).not.toBeNull();
  });

  it("keeps the trial balance balanced", async () => {
    const tb = await trialBalanceTotals(prisma);
    expect(tb.debit.equals(tb.credit)).toBe(true);
  });

  it("rejects dates outside any financial year with a friendly error", async () => {
    await expect(
      withTx((tx) =>
        postJournal(tx, {
          date: "2030-01-01", source: "VOUCHER", narration: "Future", userId,
          lines: [{ account: { key: "CASH" }, debit: "1" }, { account: { key: "CAPITAL" }, credit: "1" }],
        }),
      ),
    ).rejects.toMatchObject({ code: "PERIOD_CLOSED" });
  });
});

describe("posting engine — document numbering", () => {
  it("issues unique, consecutive numbers under concurrency", async () => {
    const numbers = await Promise.all(Array.from({ length: 15 }, () => withTx((tx) => nextDocNumber(tx, "SALE", "2026-12-10"))));
    const sorted = [...numbers].sort();
    expect(new Set(numbers).size).toBe(15);
    expect(sorted[0]).toBe("INV-2627-000001");
    expect(sorted[14]).toBe("INV-2627-000015");
  });

  it("does not consume a number when the transaction rolls back", async () => {
    await expect(
      withTx(async (tx) => {
        await nextDocNumber(tx, "PURCHASE", "2026-12-10");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await withTx((tx) => nextDocNumber(tx, "PURCHASE", "2026-12-10"))).toBe("PUR-2627-000001");
  });
});
