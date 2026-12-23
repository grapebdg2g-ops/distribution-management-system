/**
 * The database itself must refuse corrupt books even if application code has a bug.
 * These tests bypass the posting engine and write raw rows on purpose.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { postJournal } from "@/server/posting/journal";
import { freshDb, superAdmin } from "../helpers";

let userId: string;
let fyId: string;
let cashId: string;
let capitalId: string;

async function rawEntry(tx: typeof prisma | Parameters<Parameters<typeof prisma.$transaction>[0]>[0], over: Partial<{ date: string; total: string; fy: string }> = {}) {
  const total = over.total ?? "100.00";
  return tx.journalEntry.create({
    data: {
      entryNo: `RAW-${Math.random().toString(36).slice(2)}`, date: new Date(`${over.date ?? "2026-12-15"}T00:00:00Z`),
      financialYearId: over.fy ?? fyId, source: "VOUCHER", narration: "raw", totalDebit: total, totalCredit: total, createdById: userId,
    },
  });
}

beforeAll(async () => {
  await freshDb();
  userId = (await superAdmin()).user.id;
  fyId = (await prisma.financialYear.findFirstOrThrow({ where: { isCurrent: true } })).id;
  cashId = (await prisma.chartOfAccount.findUniqueOrThrow({ where: { systemKey: "CASH" } })).id;
  capitalId = (await prisma.chartOfAccount.findUniqueOrThrow({ where: { systemKey: "CAPITAL" } })).id;
});

describe("database-level accounting integrity", () => {
  it("rejects an unbalanced entry at commit", async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const e = await rawEntry(tx);
        await tx.journalLine.create({ data: { journalEntryId: e.id, lineNo: 1, accountId: cashId, debit: "100.00", date: e.date } });
        await tx.journalLine.create({ data: { journalEntryId: e.id, lineNo: 2, accountId: capitalId, credit: "90.00", date: e.date } });
      }),
    ).rejects.toThrow(/DMS_UNBALANCED_JOURNAL/);
    expect(await prisma.journalEntry.count({ where: { narration: "raw" } })).toBe(0); // rolled back
  });

  it("rejects lines whose totals do not match the header", async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const e = await rawEntry(tx, { total: "500.00" });
        await tx.journalLine.create({ data: { journalEntryId: e.id, lineNo: 1, accountId: cashId, debit: "100.00", date: e.date } });
        await tx.journalLine.create({ data: { journalEntryId: e.id, lineNo: 2, accountId: capitalId, credit: "100.00", date: e.date } });
      }),
    ).rejects.toThrow(/DMS_JOURNAL_HEADER_MISMATCH/);
  });

  it("rejects a line with both debit and credit, or negative amounts", async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const e = await rawEntry(tx);
        await tx.journalLine.create({ data: { journalEntryId: e.id, lineNo: 1, accountId: cashId, debit: "100.00", credit: "100.00", date: e.date } });
      }),
    ).rejects.toThrow(/jel_one_side/);
    await expect(
      prisma.$transaction(async (tx) => {
        const e = await rawEntry(tx);
        await tx.journalLine.create({ data: { journalEntryId: e.id, lineNo: 1, accountId: cashId, debit: "-100.00", date: e.date } });
      }),
    ).rejects.toThrow(/jel_one_side/);
  });

  it("rejects posting to a group account", async () => {
    const group = await prisma.chartOfAccount.findUniqueOrThrow({ where: { code: "1100" } });
    await expect(
      prisma.$transaction(async (tx) => {
        const e = await rawEntry(tx);
        await tx.journalLine.create({ data: { journalEntryId: e.id, lineNo: 1, accountId: group.id, debit: "100.00", date: e.date } });
      }),
    ).rejects.toThrow(/DMS_GROUP_ACCOUNT/);
  });

  it("rejects posting to an inactive account (VAT while VAT is disabled)", async () => {
    const vat = await prisma.chartOfAccount.findUniqueOrThrow({ where: { systemKey: "VAT_OUTPUT" } });
    expect(vat.isActive).toBe(false);
    await expect(
      prisma.$transaction(async (tx) => {
        const e = await rawEntry(tx);
        await tx.journalLine.create({ data: { journalEntryId: e.id, lineNo: 1, accountId: vat.id, credit: "100.00", date: e.date } });
      }),
    ).rejects.toThrow(/DMS_INACTIVE_ACCOUNT/);
  });

  it("rejects entries dated outside the financial year or in a closed year", async () => {
    await expect(rawEntry(prisma, { date: "2027-07-01" })).rejects.toThrow(/DMS_DATE_OUTSIDE_FY/);
    const data = { name: "FY 2025-26", startDate: new Date("2025-07-01T00:00:00Z"), endDate: new Date("2026-06-30T00:00:00Z"), isClosed: true };
    // Since Phase 4 a year can only be closed through an approved year-end close, never inserted closed.
    await expect(prisma.financialYear.create({ data })).rejects.toThrow(/DMS_FY_PROTECTED/);
    // A closed year (built here with the year guard switched off, then rolled back) still takes no entries.
    await expect(
      ownerDb.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`ALTER TABLE "financial_years" DISABLE TRIGGER "fy_guard"`);
        const closed = await tx.financialYear.create({ data });
        await tx.$executeRawUnsafe(`ALTER TABLE "financial_years" ENABLE TRIGGER "fy_guard"`);
        await rawEntry(tx, { date: "2026-01-10", fy: closed.id });
      }),
    ).rejects.toThrow(/DMS_FY_CLOSED/);
    expect(await prisma.financialYear.count({ where: { name: "FY 2025-26" } })).toBe(0);
  });

  it("rejects overlapping financial years", async () => {
    await expect(
      prisma.financialYear.create({ data: { name: "Overlap", startDate: new Date("2027-01-01T00:00:00Z"), endDate: new Date("2027-12-31T00:00:00Z") } }),
    ).rejects.toThrow(/fy_no_overlap/);
  });

  it("makes posted journal lines and entries immutable", async () => {
    const e = await prisma.$transaction((tx) =>
      postJournal(tx, {
        date: "2026-12-15", source: "OPENING_BALANCE", narration: "Opening cash", userId,
        lines: [{ account: { key: "CASH" }, debit: "1000" }, { account: { key: "OPENING_EQUITY" }, credit: "1000" }],
      }),
    );
    const line = await prisma.journalLine.findFirstOrThrow({ where: { journalEntryId: e.id } });
    await expect(ownerDb.journalLine.update({ where: { id: line.id }, data: { debit: "1" } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ownerDb.journalLine.delete({ where: { id: line.id } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ownerDb.journalEntry.delete({ where: { id: e.id } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(prisma.journalEntry.update({ where: { id: e.id }, data: { narration: "edited" } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(prisma.journalEntry.update({ where: { id: e.id }, data: { status: "REVERSED", totalDebit: "5", totalCredit: "5" } })).rejects.toThrow();
  });

  it("allows only one live posting per source document", async () => {
    const post = () =>
      prisma.$transaction((tx) =>
        postJournal(tx, {
          date: "2026-12-15", source: "EXPENSE", sourceId: "expense-1", narration: "Rent", userId,
          lines: [{ account: { key: "COGS" }, debit: "10" }, { account: { key: "CASH" }, credit: "10" }],
        }),
      );
    await post();
    await expect(post()).rejects.toThrow();
  });

  it("makes audit logs and login history append-only", async () => {
    // Written by the application (its transactions carry the write key; migration 20261219001100).
    const a = await withTx((tx) => tx.auditLog.create({ data: { action: "TEST", entity: "Test" } }));
    await expect(ownerDb.auditLog.update({ where: { id: a.id }, data: { action: "HACK" } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(ownerDb.auditLog.delete({ where: { id: a.id } })).rejects.toThrow(/DMS_IMMUTABLE/);
    const h = await prisma.loginHistory.create({ data: { username: "x", success: false } });
    await expect(ownerDb.loginHistory.delete({ where: { id: h.id } })).rejects.toThrow(/DMS_IMMUTABLE/);
  });

  it("enforces maker-checker on approvals", async () => {
    // A request is created pending (migration 20261219001100); deciding one's own is refused.
    const r = await withTx((tx) => tx.approvalRequest.create({ data: { type: "STOCK_ADJUSTMENT", entity: "StockAdjustment", entityId: "x", reason: "r", requestedById: userId } }));
    await expect(
      withTx((tx) => tx.approvalRequest.update({ where: { id: r.id }, data: { status: "APPROVED", decidedById: userId, decidedAt: new Date() } })),
    ).rejects.toThrow(/approval_not_self/);
    await expect(
      withTx((tx) => tx.approvalRequest.create({ data: { type: "STOCK_ADJUSTMENT", entity: "StockAdjustment", entityId: "y", reason: "r", requestedById: userId, decidedById: userId } })),
    ).rejects.toThrow(/must be PENDING and undecided/);
  });

  it("allows a single default warehouse, walk-in customer and current FY", async () => {
    await expect(prisma.warehouse.create({ data: { code: "W2", name: "Second", isDefault: true } })).rejects.toThrow();
    await expect(prisma.customer.create({ data: { code: "W2", name: "W", mobile: "x", type: "RETAIL", defaultTier: "RETAIL", isWalkIn: true } })).rejects.toThrow();
    await expect(prisma.financialYear.create({ data: { name: "X", startDate: new Date("2030-01-01T00:00:00Z"), endDate: new Date("2030-12-31T00:00:00Z"), isCurrent: true } })).rejects.toThrow();
  });

  it("rejects stock movements that would rewrite history", async () => {
    const product = await prisma.product.create({
      data: {
        code: "P-INT-1", name: "Integrity test product",
        category: { create: { name: "Integrity" } }, unit: { connect: { name: "Piece" } },
        purchasePrice: "10", wholesalePrice: "11", retailPrice: "12",
      },
    });
    const wh = await prisma.warehouse.findFirstOrThrow({ where: { isDefault: true } });
    // Simulates what the Phase 2 stock engine will write; the row is then immutable.
    const m = await prisma.stockMovement.create({
      data: {
        warehouseId: wh.id, productId: product.id, movementDate: new Date("2026-12-15T00:00:00Z"), type: "OPENING",
        qty: "5", unitCost: "10", totalCost: "50", qtyAfter: "5", avgCostAfter: "10", sourceType: "TEST", sourceId: "t", createdById: userId,
      },
    });
    await expect(ownerDb.stockMovement.update({ where: { id: m.id }, data: { qty: "50" } })).rejects.toThrow(/DMS_IMMUTABLE/);
    await expect(
      prisma.stockMovement.create({
        data: {
          warehouseId: wh.id, productId: product.id, movementDate: new Date("2026-12-15T00:00:00Z"), type: "OPENING",
          qty: "0", unitCost: "10", totalCost: "0", qtyAfter: "5", avgCostAfter: "10", sourceType: "TEST", sourceId: "t", createdById: userId,
        },
      }),
    ).rejects.toThrow(/sm_qty_nonzero/);
  });
});
