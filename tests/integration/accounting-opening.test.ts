/**
 * Phase 4 step 8 (M6; owner decision D12): opening balances review, correction by reversal (D7, D8),
 * and the 3900 → Capital transfer journal voucher (C1: always approved by another user).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { submitImport, uploadImport } from "@/server/modules/imports/service";
import { decide } from "@/server/modules/approvals/decide";
import { openingSummary, openingTransferPreset } from "@/server/modules/accounting/opening";
import { reverseDocument } from "@/server/modules/accounting/reversals";
import { createVoucher, postVoucher } from "@/server/modules/accounting/vouchers";
import { reverseJournal } from "@/server/posting/journal";
import { systemAccount } from "@/server/posting/accounts";
import { accountBalance, customerBalance } from "@/server/posting/ledger";
import { GET as summaryGet } from "@/app/api/v1/opening-balances/summary/route";
import { POST as reversePost } from "@/app/api/v1/opening-balances/[journalId]/reverse/route";
import { runChecks } from "../../scripts/verify-ledgers";
import { call } from "../http";
import { freshDb, fundAccount, makeProduct, meta, superAdmin, userWithRole } from "../helpers";

type Who = Awaited<ReturnType<typeof userWithRole>>;
let admin: Awaited<ReturnType<typeof superAdmin>>;
let accountant: Who, accountant2: Who;
let customerId: string, cashMoney: string;

const bal = async (key: string) => (await accountBalance(prisma, (await systemAccount(prisma, key as never)).id)).toFixed(2);
const ledgersOk = async () => expect((await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok)).toEqual([]);
const importOpening = async (type: string, csv: string) => {
  const job = await uploadImport(admin.auth, { type, fileName: `${type}.csv`, date: "2026-07-01", buf: Buffer.from(csv) }, meta);
  await submitImport(admin.auth, job.id, meta);
  const req = await prisma.approvalRequest.findFirstOrThrow({ where: { entity: "ImportJob", entityId: job.id, status: "PENDING" } });
  await decide(accountant.auth, req.id, "APPROVED", null, meta);
  return job.id;
};
const entryOf = async (category: string) => (await openingSummary()).entries.find((e) => e.category === category && e.status === "POSTED")!;

beforeAll(async () => {
  await freshDb();
  admin = await superAdmin();
  accountant = await userWithRole("ACCOUNTANT");
  accountant2 = await userWithRole("ACCOUNTANT");
  const p = await makeProduct({ name: "Soap" });
  const code = (await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).code;
  await prisma.supplier.create({ data: { code: "S1", companyName: "Karim Traders", mobile: "01711111111" } });
  customerId = (await prisma.customer.create({ data: { code: "C1", name: "Rahim", mobile: "01811111111", type: "RETAIL", defaultTier: "RETAIL" } })).id;
  cashMoney = (await prisma.moneyAccount.findFirstOrThrow({ where: { coa: { systemKey: "CASH" } } })).id;
  await importOpening("OPENING_STOCK", `Product Code,Quantity,Unit Cost\n${code},10,50\n`);
  await importOpening("CUSTOMER_OPENING_BALANCES", "Customer Code,Amount\nC1,5250.50\n");
  await importOpening("SUPPLIER_OPENING_BALANCES", "Supplier Code,Amount\nS1,-500\n");
  await fundAccount(cashMoney, "100000", "2026-07-01");
});

describe("opening balances review (M6)", () => {
  it("lists every opening entry, totals by category and verifies the position", async () => {
    const s = await openingSummary();
    expect(s.entries.map((e) => e.category).sort()).toEqual(["CUSTOMERS", "MONEY", "STOCK", "SUPPLIERS"]);
    expect(s.netAssets).toBe("106250.50"); // 500 stock + 5,250.50 AR + 500 advance to supplier + 100,000 cash
    expect(s.equityBalance).toBe("106250.50");
    expect(s.difference).toBe("0.00");
    expect(s.totals.find((t) => t.category === "SUPPLIERS")!.equityEffect).toBe("500.00");
    expect(s.trialBalance!.balanced).toBe(true);
    expect(s).toMatchObject({ verified: true, canTransfer: true, goLive: "2026-07-01" });
    expect(s.entries.find((e) => e.category === "STOCK")!.reversible).toBe(false);
  });

  it("refuses to reverse opening stock: that is corrected by a stock adjustment (D12)", async () => {
    const stock = await entryOf("STOCK");
    await expect(reverseDocument(accountant.auth, "JournalEntry", stock.id, { reason: "Wrong count" }, meta)).rejects.toThrow(/stock adjustment/);
  });

  it("needs a reason", async () => {
    const cust = await entryOf("CUSTOMERS");
    await expect(reverseDocument(accountant.auth, "JournalEntry", cust.id, { reason: "" }, meta)).rejects.toThrow();
  });

  it("reverses a customer opening balance at or below the threshold at once, so a corrected import can follow", async () => {
    const cust = await entryOf("CUSTOMERS");
    const r = await reverseDocument(accountant.auth, "JournalEntry", cust.id, { reason: "Wrong amount" }, meta);
    expect(r).toMatchObject({ status: "REVERSED", date: "2026-07-01" }); // D8: the period is open
    expect((await customerBalance(prisma, customerId)).toFixed(2)).toBe("0.00");
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).openingBalance.toFixed(2)).toBe("0.00");
    await expect(reverseDocument(accountant.auth, "JournalEntry", cust.id, { reason: "Again" }, meta)).rejects.toThrow(/already reversed/);
    // Only opening-balance entries: not their reversal entry, nor any other journal entry.
    const rev = await prisma.journalEntry.findFirstOrThrow({ where: { reversalOfId: cust.id } });
    await expect(reverseDocument(accountant.auth, "JournalEntry", rev.id, { reason: "x" }, meta)).rejects.toThrow(/not found/i);

    // Migration 000600/000700 review: with the entry reversed, a hand edit still cannot invent a figure,
    // nor can a user without accounting:APPROVE reverse an opening entry.
    await expect(prisma.customer.update({ where: { id: customerId }, data: { openingBalance: "4000", openingBalanceDate: new Date("2026-07-01T00:00:00Z") } })).rejects.toThrow(/DMS_OPENING_BALANCE_POSTED/);
    await expect(prisma.customer.update({ where: { id: customerId }, data: { openingBalanceDate: new Date("2026-07-01T00:00:00Z") } })).rejects.toThrow(/DMS_OPENING_BALANCE_POSTED/);
    const sup = await entryOf("SUPPLIERS");
    await expect(reverseDocument((await userWithRole("MANAGER")).auth, "JournalEntry", sup.id, { reason: "x" }, meta)).rejects.toThrow(/accounting approve/);

    await importOpening("CUSTOMER_OPENING_BALANCES", "Customer Code,Amount\nC1,4000\n");
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).openingBalance.toFixed(2)).toBe("4000.00");
    // The informational copy still cannot be edited by hand: it must match the ledger.
    await expect(prisma.customer.update({ where: { id: customerId }, data: { openingBalance: "3999" } })).rejects.toThrow(/DMS_OPENING_BALANCE_POSTED/);
    await expect(prisma.customer.update({ where: { id: customerId }, data: { openingBalanceDate: new Date("2026-07-02T00:00:00Z") } })).rejects.toThrow(/DMS_OPENING_BALANCE_POSTED/);
    // A customer that never had an opening balance cannot be given one by hand either.
    const other = await prisma.customer.create({ data: { code: "C9", name: "No Opening", mobile: "01811111198", type: "RETAIL", defaultTier: "RETAIL" } });
    await expect(prisma.customer.update({ where: { id: other.id }, data: { openingBalance: "100", openingBalanceDate: new Date("2026-07-01T00:00:00Z") } })).rejects.toThrow(/DMS_OPENING_BALANCE_POSTED/);
    expect((await customerBalance(prisma, customerId)).toFixed(2)).toBe("4000.00");
    const s = await openingSummary();
    expect(s.entries.filter((e) => e.category === "CUSTOMERS").map((e) => e.status).sort()).toEqual(["POSTED", "REVERSED"]);
    expect(s).toMatchObject({ netAssets: "105000.00", equityBalance: "105000.00", verified: true });
    await ledgersOk();
  });

  it("above the threshold a reversal waits for another user's approval (D7) and the review is not verified meanwhile", async () => {
    const cash = await entryOf("MONEY");
    const r = await reverseDocument(accountant.auth, "JournalEntry", cash.id, { reason: "Counted again" }, meta);
    expect(r.status).toBe("PENDING_APPROVAL");
    const s = await openingSummary();
    expect(s.verified).toBe(false);
    expect(s.entries.find((e) => e.id === cash.id)!.pendingReversalId).toBe(r.status === "PENDING_APPROVAL" ? r.approvalId : null);
    if (r.status !== "PENDING_APPROVAL") return;
    await expect(decide(accountant.auth, r.approvalId, "APPROVED", null, meta)).rejects.toThrow();
    await decide(accountant2.auth, r.approvalId, "APPROVED", null, meta);
    expect(await bal("CASH")).toBe("0.00");
    const reversal = await prisma.journalEntry.findFirstOrThrow({ where: { reversalOfId: cash.id } });
    expect(reversal.approvalRequestId).toBe(r.approvalId);
    await fundAccount(cashMoney, "80000", "2026-07-01");
    expect((await openingSummary()).verified).toBe(true);
    await ledgersOk();
  });

  it("the database refuses a large opening reversal without an approval", async () => {
    const cash = await entryOf("MONEY");
    await expect(withTx((tx) => reverseJournal(tx, cash.id, { date: "2026-07-01", reason: "Bypass", userId: accountant.auth.user.id }))).rejects.toThrow(/DMS_APPROVAL_REQUIRED/);
  });

  it("transfers what is left on 3900 to Capital by an approved journal voucher (D12, C1)", async () => {
    const preset = await openingTransferPreset();
    expect(preset!.lines.map((l) => [l.debit, l.credit])).toEqual([["85000.00", ""], ["", "85000.00"]]);
    const v = await createVoucher(accountant.auth, { type: "JOURNAL", date: "2026-12-01", narration: preset!.narration, lines: preset!.lines.map((l) => ({ ...l, debit: l.debit || "0", credit: l.credit || "0" })) }, meta);
    const r = await postVoucher(accountant.auth, v.id, {}, meta);
    expect(r.status).toBe("PENDING_APPROVAL"); // 3900 always needs approval, whatever the amount
    if (r.status !== "PENDING_APPROVAL") return;
    expect((await openingSummary()).verified).toBe(false);
    await decide(accountant2.auth, r.approvalId, "APPROVED", null, meta);
    expect(await bal("OPENING_EQUITY")).toBe("0.00");
    const s = await openingSummary();
    expect(s).toMatchObject({ equityBalance: "0.00", transferredToCapital: "85000.00", difference: "0.00", verified: true, canTransfer: false });
    expect(s.entries.some((e) => e.category === "JOURNAL")).toBe(true);
    expect(await openingTransferPreset()).toBeNull();
    await ledgersOk();
  });

  it("API: the summary needs accounting VIEW; reversing needs accounting APPROVE", async () => {
    const manager = await userWithRole("MANAGER");
    const deo = await userWithRole("DATA_ENTRY_OPERATOR");
    expect((await call(summaryGet, "/api/v1/opening-balances/summary", manager)).status).toBe(200);
    expect((await call(summaryGet, "/api/v1/opening-balances/summary", deo)).status).toBe(403);
    const sup = await entryOf("SUPPLIERS");
    const res = await call(reversePost, `/api/v1/opening-balances/${sup.id}/reverse`, manager, { method: "POST", body: { reason: "x" }, params: { journalId: sup.id }, idempotencyKey: "ob-rev-mgr-1" });
    expect(res.status).toBe(403);
    const ok = await call(reversePost, `/api/v1/opening-balances/${sup.id}/reverse`, accountant, { method: "POST", body: { reason: "Advance was settled before go-live" }, params: { journalId: sup.id }, idempotencyKey: "ob-rev-acc-1" });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ data: { status: "REVERSED" } });
  });
});
