/**
 * Phase 4, step 1: database and engine guards (docs/PHASE4_PLAN.md §7, D1–D3, D7, D9, D10, D13, C1–C5, M2, M3).
 * Several tests bypass the services and write raw rows on purpose: the database must refuse them itself.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma, withTx, type Tx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { postJournal, reverseJournal } from "@/server/posting/journal";
import { toAppError } from "@/server/http/handler";
import { createRep } from "@/server/modules/sr/service";
import { freshDb, meta, superAdmin, userWithRole, userWithCustomRole, makeProduct, mainWarehouse, receiveStock, fundAccount } from "../helpers";

let adminA: string; // Super Admin
let adminB: string; // Admin
let accountant: string;
let fyId: string;
let cashCoa: string;

const coa = async (key: string) => (await prisma.chartOfAccount.findUniqueOrThrow({ where: { systemKey: key } })).id;
const fy = () => prisma.financialYear.findUniqueOrThrow({ where: { id: fyId } });

/** A request raised and then decided, as the application does (unlock and close requests must start PENDING). */
async function approval(type: string, entity: string, entityId: string, requestedById: string, decidedById: string, payload?: object) {
  // Approval rows are written through the application's (attested) transactions (migration 20261219001100).
  const r = await withTx((tx) => tx.approvalRequest.create({
    data: { type: type as never, entity, entityId, reason: "test", requestedById, payload: payload ?? undefined },
  })); // a non-Admin requester is refused here for unlock / close (migration 000700)
  try {
    return await withTx((tx) => tx.approvalRequest.update({ where: { id: r.id }, data: { status: "APPROVED", decidedById, decidedAt: new Date() } }));
  } catch (e) {
    // A refused decision leaves the request pending (one pending request per document): withdraw it.
    await withTx((tx) => tx.approvalRequest.update({ where: { id: r.id }, data: { status: "CANCELLED" } }));
    throw e;
  }
}

/** A voucher posted the way the voucher service will post it (draft → journal → POSTED). */
async function postVoucher(tx: Tx, type: "RECEIPT" | "PAYMENT" | "CONTRA" | "JOURNAL", lines: Parameters<typeof postJournal>[1]["lines"], opts: { date?: string; approvalRequestId?: string } = {}) {
  const date = opts.date ?? "2026-12-15";
  const v = await tx.voucher.create({ data: { type, date: new Date(`${date}T00:00:00Z`), narration: "test voucher", amount: "0", createdById: adminA } });
  const je = await postJournal(tx, { date, source: "VOUCHER", sourceId: v.id, narration: "test voucher", userId: adminA, lines, approvalRequestId: opts.approvalRequestId });
  return tx.voucher.update({
    where: { id: v.id },
    data: { status: "POSTED", journalEntryId: je.id, voucherNo: `T-${v.id}`, amount: je.totalDebit, postedAt: new Date(), postedById: adminA, approvalRequestId: opts.approvalRequestId ?? null },
  });
}

beforeAll(async () => {
  await freshDb();
  adminA = (await superAdmin()).user.id;
  adminB = (await userWithRole("ADMIN")).user.id;
  accountant = (await userWithRole("ACCOUNTANT")).user.id;
  fyId = (await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } })).id;
  cashCoa = await coa("CASH");
  const cash = await prisma.moneyAccount.findFirstOrThrow({ where: { coaId: cashCoa } });
  await fundAccount(cash.id, "500000.00");
});

describe("accounting documents: restricted accounts and approvals (D1, D9, D10, C1, C3)", () => {
  it("refuses AR on a receipt voucher, also in the database", async () => {
    const customer = await prisma.customer.create({ data: { code: "C-P4-1", name: "Test Customer P4", mobile: "01711111111", type: "RETAIL", defaultTier: "RETAIL" } });
    await expect(withTx((tx) => postVoucher(tx, "RECEIPT", [
      { account: { key: "CASH" }, debit: "100" }, { account: { key: "AR" }, credit: "100", customerId: customer.id },
    ]))).rejects.toThrow(/DMS_ACCOUNT_RESTRICTED: .*only in a journal voucher/);
  });

  it("refuses SR Receivable and Commission Payable in any voucher (service and database)", async () => {
    const { auth } = await superAdmin();
    const rep = await createRep(auth, { name: "Test Rep P4", type: "SR", mobile: "01722222222" }, meta);
    await expect(withTx((tx) => postVoucher(tx, "JOURNAL", [
      { account: { key: "SR_RECEIVABLE" }, debit: "100", salesRepId: rep.id }, { account: { key: "CASH" }, credit: "100" },
    ]))).rejects.toThrow(/DMS_ACCOUNT_RESTRICTED: .*cannot be used in vouchers/);
    // A raw line written without the engine is refused too.
    const srCoa = await coa("SR_RECEIVABLE");
    await expect(prisma.$transaction(async (tx) => {
      const v = await tx.voucher.create({ data: { type: "JOURNAL", date: new Date("2026-12-15T00:00:00Z"), narration: "raw", amount: "0", createdById: adminA } });
      const e = await tx.journalEntry.create({ data: { entryNo: `RAW-${v.id}`, date: v.date, financialYearId: fyId, source: "VOUCHER", sourceId: v.id, narration: "raw", totalDebit: "1", totalCredit: "1", createdById: adminA } });
      await tx.journalLine.create({ data: { journalEntryId: e.id, lineNo: 1, accountId: srCoa, debit: "1", salesRepId: rep.id, date: e.date } });
    })).rejects.toThrow(/DMS_ACCOUNT_RESTRICTED/);
  });

  it("posts a JV of exactly the threshold without approval, but refuses one paisa more", async () => {
    await withTx((tx) => postVoucher(tx, "JOURNAL", [{ account: { key: "DRAWINGS" }, debit: "50000.00" }, { account: { key: "CASH" }, credit: "50000.00" }]));
    await expect(withTx((tx) => postVoucher(tx, "JOURNAL", [{ account: { key: "DRAWINGS" }, debit: "50000.01" }, { account: { key: "CASH" }, credit: "50000.01" }])))
      .rejects.toThrow(/DMS_APPROVAL_REQUIRED/);
  });

  it("posts a large JV with a second person's approval, never with the maker's own", async () => {
    await expect(approval("JOURNAL_VOUCHER", "Voucher", "x", adminA, adminA)).rejects.toThrow(/approval_not_self/);
    const posted = await withTx(async (tx) => {
      const v = await tx.voucher.create({ data: { type: "JOURNAL", date: new Date("2026-12-15T00:00:00Z"), narration: "large", amount: "0", createdById: adminA } });
      const p = await tx.approvalRequest.create({ data: { type: "JOURNAL_VOUCHER", entity: "Voucher", entityId: v.id, reason: "t", requestedById: adminA } });
      const a = await tx.approvalRequest.update({ where: { id: p.id }, data: { status: "APPROVED", decidedById: accountant, decidedAt: new Date() } });
      const je = await postJournal(tx, { date: "2026-12-15", source: "VOUCHER", sourceId: v.id, narration: "large", userId: adminA, approvalRequestId: a.id,
        lines: [{ account: { key: "DRAWINGS" }, debit: "60000" }, { account: { key: "CASH" }, credit: "60000" }] });
      return tx.voucher.update({ where: { id: v.id }, data: { status: "POSTED", journalEntryId: je.id, voucherNo: "T-LARGE", amount: je.totalDebit, postedAt: new Date(), postedById: adminA, approvalRequestId: a.id } });
    });
    expect(posted.status).toBe("POSTED");
  });

  it("requires approval for any JV touching Opening Balance Equity, whatever the amount (C1)", async () => {
    await expect(withTx((tx) => postVoucher(tx, "JOURNAL", [{ account: { key: "OPENING_EQUITY" }, debit: "10" }, { account: { key: "CAPITAL" }, credit: "10" }])))
      .rejects.toThrow(/DMS_APPROVAL_REQUIRED/);
  });

  it("keeps posted vouchers immutable and undeletable", async () => {
    const v = await withTx((tx) => postVoucher(tx, "PAYMENT", [{ account: { key: "DRAWINGS" }, debit: "5" }, { account: { key: "CASH" }, credit: "5" }]));
    await expect(prisma.voucher.update({ where: { id: v.id }, data: { narration: "changed" } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ownerDb.voucher.delete({ where: { id: v.id } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(prisma.voucher.update({ where: { id: v.id }, data: { status: "DRAFT" } })).rejects.toThrow(/DMS_IMMUTABLE/);
  });

  it("refuses a large reversal of a voucher without an approval (D7)", async () => {
    const v = await withTx(async (tx) => {
      const vv = await tx.voucher.create({ data: { type: "PAYMENT", date: new Date("2026-12-15T00:00:00Z"), narration: "big pv", amount: "0", createdById: adminA } });
      const je = await postJournal(tx, { date: "2026-12-15", source: "VOUCHER", sourceId: vv.id, narration: "big pv", userId: adminA, lines: [{ account: { key: "DRAWINGS" }, debit: "70000" }, { account: { key: "CASH" }, credit: "70000" }] });
      return tx.voucher.update({ where: { id: vv.id }, data: { status: "POSTED", journalEntryId: je.id, voucherNo: "T-BIGPV", amount: je.totalDebit, postedAt: new Date(), postedById: adminA } });
    });
    await expect(withTx((tx) => reverseJournal(tx, v.journalEntryId!, { date: "2026-12-15", reason: "mistake", userId: adminA })))
      .rejects.toThrow(/DMS_APPROVAL_REQUIRED/);
    const a = await approval("REVERSAL", "Voucher", v.id, adminA, accountant);
    // The entry and its voucher are reversed together (Phase 6 Step 2).
    const done = await withTx(async (tx) => {
      const rev = await reverseJournal(tx, v.journalEntryId!, { date: "2026-12-15", reason: "mistake", userId: adminA, approvalRequestId: a.id });
      return tx.voucher.update({ where: { id: v.id }, data: { status: "REVERSED", reversalEntryId: rev.id, reversedAt: new Date(), reversedById: adminA, reversalReason: "mistake", reversalApprovalId: a.id } });
    });
    expect(done.status).toBe("REVERSED");
  });
});

describe("Chart of Accounts protection (D3, C5)", () => {
  it("lets a system account be renamed but not re-coded, re-typed or deactivated", async () => {
    const id = await coa("DRAWINGS");
    await prisma.chartOfAccount.update({ where: { id }, data: { name: "Owner Drawings" } });
    await expect(prisma.chartOfAccount.update({ where: { id }, data: { code: "3299" } })).rejects.toThrow(/DMS_ACCOUNT_PROTECTED/);
    await expect(prisma.chartOfAccount.update({ where: { id }, data: { isActive: false } })).rejects.toThrow(/DMS_ACCOUNT_PROTECTED/);
    await expect(ownerDb.chartOfAccount.delete({ where: { id } })).rejects.toThrow(/DMS_ACCOUNT_PROTECTED/);
  });

  it("protects the history of a posted account and deactivates only at zero balance", async () => {
    const group = await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "6000" } });
    const acc = await prisma.chartOfAccount.create({ data: { code: "6991", name: "Test Expense P4", type: "EXPENSE", normalBalance: "DEBIT", parentId: group.id } });
    await withTx((tx) => postVoucher(tx, "PAYMENT", [{ account: { id: acc.id }, debit: "20" }, { account: { key: "CASH" }, credit: "20" }]));
    await prisma.chartOfAccount.update({ where: { id: acc.id }, data: { name: "Test Expense P4 renamed" } });
    await expect(prisma.chartOfAccount.update({ where: { id: acc.id }, data: { code: "6992" } })).rejects.toThrow(/DMS_ACCOUNT_PROTECTED/);
    await expect(prisma.chartOfAccount.update({ where: { id: acc.id }, data: { isActive: false } })).rejects.toThrow(/balance is zero/);
    await expect(ownerDb.chartOfAccount.delete({ where: { id: acc.id } })).rejects.toThrow(/DMS_ACCOUNT_PROTECTED/);
    // A parent must be a group of the same type.
    await expect(prisma.chartOfAccount.create({ data: { code: "6993", name: "Bad parent", type: "INCOME", normalBalance: "CREDIT", parentId: group.id } }))
      .rejects.toThrow(/DMS_ACCOUNT_INVALID/);
  });

  it("still lets the VAT setting switch the VAT accounts on and off", async () => {
    await prisma.chartOfAccount.updateMany({ where: { systemKey: { in: ["VAT_INPUT", "VAT_OUTPUT"] } }, data: { isActive: true } });
    await prisma.chartOfAccount.updateMany({ where: { systemKey: { in: ["VAT_INPUT", "VAT_OUTPUT"] } }, data: { isActive: false } });
  });
});

describe("roles (D13: custom roles cannot become Admin)", () => {
  it("fixes role codes and reserves the Admin codes for system roles", async () => {
    const custom = await prisma.role.create({ data: { code: "P4_CUSTOM", name: "P4 Custom" } });
    await expect(prisma.role.update({ where: { id: custom.id }, data: { code: "ADMIN_2" } })).rejects.toThrow(/DMS_ROLE_PROTECTED/);
    await expect(prisma.role.update({ where: { id: custom.id }, data: { isSystem: true } })).rejects.toThrow(/DMS_ROLE_PROTECTED/);
    const admin = await prisma.role.findUniqueOrThrow({ where: { code: "ADMIN" } });
    await expect(prisma.role.update({ where: { id: admin.id }, data: { code: "ADMIN_OLD" } })).rejects.toThrow(/DMS_ROLE_PROTECTED/);
    await expect(ownerDb.role.delete({ where: { id: admin.id } })).rejects.toThrow(/DMS_ROLE_PROTECTED/);
  });
});

describe("period lock, unlock and close (D2, D13, M2, M3)", () => {
  beforeEach(async () => {
    // A refused posting leaves its draft behind; drafts dated inside a lock block it (C4), so clear them.
    await prisma.purchaseCost.deleteMany({ where: { purchase: { status: "DRAFT" } } });
    await prisma.purchaseItem.deleteMany({ where: { purchase: { status: "DRAFT" } } });
    await prisma.purchase.deleteMany({ where: { status: "DRAFT" } });
    // Start each test unlocked: an approved unlock by two Admins back to no lock.
    const f = await fy();
    if (f.lockedThrough) {
      const a = await approval("PERIOD_UNLOCK", "FinancialYear", fyId, adminA, adminB, { lockedThrough: null });
      await prisma.financialYear.update({ where: { id: fyId }, data: { lockedThrough: null, lastUnlockApprovalId: a.id } });
    }
  });

  const lock = (through: string) => prisma.financialYear.update({ where: { id: fyId }, data: { lockedThrough: new Date(`${through}T00:00:00Z`), lockedAt: new Date(), lockedById: accountant } });

  it("refuses journals and stock movements on or before the lock date (service and database)", async () => {
    const p = await makeProduct();
    await receiveStock(p.id, "10", "10", "2026-12-05");
    await lock("2026-12-10");
    // Engine
    await expect(withTx((tx) => postVoucher(tx, "PAYMENT", [{ account: { key: "DRAWINGS" }, debit: "1" }, { account: { key: "CASH" }, credit: "1" }], { date: "2026-12-10" })))
      .rejects.toThrow(/locked through 10-12-2026/);
    await expect(receiveStock(p.id, "1", "10", "2026-12-08")).rejects.toThrow(/locked through 10-12-2026/);
    // The day after the lock is open.
    await withTx((tx) => postVoucher(tx, "PAYMENT", [{ account: { key: "DRAWINGS" }, debit: "1" }, { account: { key: "CASH" }, credit: "1" }], { date: "2026-12-11" }));
    // Database: raw journal entry and raw stock movement.
    await expect(prisma.journalEntry.create({ data: { entryNo: "RAW-LOCK", date: new Date("2026-12-09T00:00:00Z"), financialYearId: fyId, source: "VOUCHER", narration: "raw", totalDebit: "1", totalCredit: "1", createdById: adminA } }))
      .rejects.toThrow(/DMS_PERIOD_LOCKED/);
    const wh = await mainWarehouse();
    await expect(prisma.stockMovement.create({ data: { warehouseId: wh.id, productId: p.id, movementDate: new Date("2026-12-09T00:00:00Z"), type: "ADJUSTMENT_IN", qty: "1", unitCost: "10", totalCost: "10", qtyAfter: "11", avgCostAfter: "10", sourceType: "RAW", sourceId: "raw", createdById: adminA } }))
      .rejects.toThrow(/DMS_PERIOD_LOCKED/);
    // The API error is a clear PERIOD_CLOSED message, not an internal error.
    const err = toAppError(new Error('DMS_PERIOD_LOCKED: the books are locked through 10-12-2026. Use a later date.'));
    expect(err.code).toBe("PERIOD_CLOSED");
    expect(err.message).toMatch(/locked through 10-12-2026/);
  });

  it("refuses a lock date after today or outside the year", async () => {
    await expect(lock("2027-06-30")).rejects.toThrow(/DMS_FY_PROTECTED/);
    await expect(lock("2026-06-30")).rejects.toThrow(/DMS_FY_PROTECTED/);
  });

  it("moves the lock back only with an unlock approved by a second system Admin, used once", async () => {
    await lock("2026-12-10");
    // No approval.
    await expect(prisma.financialYear.update({ where: { id: fyId }, data: { lockedThrough: new Date("2026-12-01T00:00:00Z") } })).rejects.toThrow(/DMS_ADMIN_ONLY/);
    // Decided by an Accountant (not an Admin).
    // Decided by an Accountant (not an Admin): the decision itself is refused (migration 000700).
    await expect(approval("PERIOD_UNLOCK", "FinancialYear", fyId, adminA, accountant, { lockedThrough: "2026-12-01" })).rejects.toThrow(/DMS_ADMIN_ONLY/);
    // A custom role holding every relevant permission is still not an Admin.
    const custom = await userWithCustomRole("P4_FAKE_ADMIN", [["accounting", "APPROVE"], ["settings", "APPROVE"], ["approvals", "APPROVE"]]);
    await expect(approval("PERIOD_UNLOCK", "FinancialYear", fyId, adminA, custom.user.id, { lockedThrough: "2026-12-01" })).rejects.toThrow(/DMS_ADMIN_ONLY/);
    // Nor can such a user raise the request.
    await expect(approval("PERIOD_UNLOCK", "FinancialYear", fyId, custom.user.id, adminA, { lockedThrough: "2026-12-01" })).rejects.toThrow(/DMS_ADMIN_ONLY/);
    // Wrong date in the approval.
    const ok = await approval("PERIOD_UNLOCK", "FinancialYear", fyId, adminA, adminB, { lockedThrough: "2026-12-01" });
    await expect(prisma.financialYear.update({ where: { id: fyId }, data: { lockedThrough: new Date("2026-12-02T00:00:00Z"), lastUnlockApprovalId: ok.id } })).rejects.toThrow(/DMS_ADMIN_ONLY/);
    // Correct.
    await prisma.financialYear.update({ where: { id: fyId }, data: { lockedThrough: new Date("2026-12-01T00:00:00Z"), lastUnlockApprovalId: ok.id } });
    expect(await prisma.financialYearUnlock.count({ where: { approvalId: ok.id } })).toBe(1);
    // Re-lock, then try to reuse the same approval.
    await lock("2026-12-10");
    await expect(prisma.financialYear.update({ where: { id: fyId }, data: { lockedThrough: new Date("2026-12-01T00:00:00Z") } })).rejects.toThrow(/DMS_ADMIN_ONLY/);
    // Replay after a later unlock has freed the column: the applied-once record still refuses it.
    const second = await approval("PERIOD_UNLOCK", "FinancialYear", fyId, adminA, adminB, { lockedThrough: "2026-12-03" });
    await prisma.financialYear.update({ where: { id: fyId }, data: { lockedThrough: new Date("2026-12-03T00:00:00Z"), lastUnlockApprovalId: second.id } });
    await lock("2026-12-10");
    await expect(prisma.financialYear.update({ where: { id: fyId }, data: { lockedThrough: new Date("2026-12-01T00:00:00Z"), lastUnlockApprovalId: ok.id } })).rejects.toThrow(/DMS_ADMIN_ONLY/);
    // A decided unlock request cannot be edited to another date.
    await expect(prisma.approvalRequest.update({ where: { id: ok.id }, data: { payload: { lockedThrough: "2026-11-01" } } })).rejects.toThrow(/DMS_IMMUTABLE/);
  });

  it("closes a year only with an approved close by two Admins, and never reopens it", async () => {
    const past = await prisma.financialYear.create({ data: { name: "FY 2025-26 (P4 test)", startDate: new Date("2025-07-01T00:00:00Z"), endDate: new Date("2026-06-30T00:00:00Z") } });
    await prisma.financialYear.update({ where: { id: past.id }, data: { lockedThrough: past.endDate, lockedAt: new Date(), lockedById: accountant } });
    await expect(prisma.financialYear.update({ where: { id: past.id }, data: { isClosed: true, closedAt: new Date(), closedById: adminA } })).rejects.toThrow(/DMS_ADMIN_ONLY/);
    await expect(approval("YEAR_END_CLOSE", "FinancialYear", past.id, adminA, accountant)).rejects.toThrow(/DMS_ADMIN_ONLY/);
    const a = await approval("YEAR_END_CLOSE", "FinancialYear", past.id, adminA, adminB);
    await prisma.financialYear.update({ where: { id: past.id }, data: { isClosed: true, closedAt: new Date(), closedById: adminB, closeApprovalId: a.id } });
    await expect(prisma.financialYear.update({ where: { id: past.id }, data: { isClosed: false } })).rejects.toThrow(/DMS_FY_CLOSED_FINAL/);
    await expect(prisma.financialYear.update({ where: { id: past.id }, data: { lockedThrough: new Date("2026-01-01T00:00:00Z") } })).rejects.toThrow(/DMS_FY_CLOSED_FINAL/);
    await expect(ownerDb.financialYear.delete({ where: { id: past.id } })).rejects.toThrow(/DMS_FY_PROTECTED/);
  });
});
