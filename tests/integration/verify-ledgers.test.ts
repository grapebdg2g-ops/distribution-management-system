import { beforeAll, describe, expect, it } from "vitest";
import { prisma, withTx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { postJournal, reverseJournal } from "@/server/posting/journal";
import { runChecks } from "../../scripts/verify-ledgers";
import { freshDb, superAdmin } from "../helpers";

const url = process.env.DATABASE_URL!;
let userId: string;

beforeAll(async () => {
  await freshDb();
  userId = (await superAdmin()).user.id;
  const customerId = (await prisma.customer.create({ data: { code: "C9", name: "Verify Store", mobile: "01799999999", type: "RETAIL", defaultTier: "RETAIL" } })).id;
  await withTx((tx) => postJournal(tx, {
    date: "2026-12-01", source: "OPENING_BALANCE", narration: "Capital", userId,
    lines: [{ account: { key: "CASH" }, debit: "1000" }, { account: { key: "CAPITAL" }, credit: "1000" }],
  }));
  const e = await withTx((tx) => postJournal(tx, {
    date: "2026-12-02", source: "OPENING_BALANCE", narration: "Customer opening due", userId,
    lines: [{ account: { key: "AR" }, debit: "250", customerId }, { account: { key: "OPENING_EQUITY" }, credit: "250" }],
  }));
  await withTx((tx) => reverseJournal(tx, e.id, { date: "2026-12-03", reason: "Entered twice", userId }));
});

describe("verify-ledgers script", () => {
  it("passes on books written by the posting engine", async () => {
    const results = await runChecks(url);
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.length).toBe(62); // + 1 Phase 6 attachment check + 2 Phase 6 reversal checks // + 3 Phase 5 R1 checks (write-off / offset reversals) + 6 Phase 5 Step 4 commission checks + 2 Phase 5 Step 5 target checks + 9 Phase 5 Step 6 staff / salary checks + 2 Phase 5 Step 7 messaging checks + 8 Phase 5 Step 9 field-cash, assignment and opt-out checks + 1 Step 10a commission payment reversal check + 1 Phase 6 database role check
  });

  it("detects a journal line tampered with outside the engine", async () => {
    await ownerDb.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "journal_entry_lines" DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`UPDATE "journal_entry_lines" SET "debit" = "debit" + 1 WHERE "id" = (SELECT "id" FROM "journal_entry_lines" WHERE "debit" > 0 ORDER BY "id" LIMIT 1)`);
      await tx.$executeRawUnsafe(`ALTER TABLE "journal_entry_lines" ENABLE TRIGGER USER`);
    });
    const failed = (await runChecks(url)).filter((r) => !r.ok).map((r) => r.name);
    expect(failed).toContain("Every journal entry balances and matches its header totals");
    expect(failed).toContain("Trial balance: total debits equal total credits");
  });
});
