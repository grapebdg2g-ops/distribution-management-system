/**
 * Phase 6 Step 2a (OD-50; migration 20261225000000_phase6_mirror_reversals): a reversal has the same lines as its
 * original with debit and credit exchanged. The attacks use the application's own database role and write key and
 * reverse the document correctly in every other respect, so only this rule can refuse them.
 */
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma, withTx, type Tx } from "@/server/db";
import { ownerDb } from "../owner-db";
import { runChecks } from "../../scripts/verify-ledgers";
import { postJournal, type JournalLineInput } from "@/server/posting/journal";
import { createCollection } from "@/server/modules/sales/collections";
import { recordExpenseIncome } from "@/server/modules/accounting/expenses";
import { reverseDocument } from "@/server/modules/accounting/reversals";
import { createRep } from "@/server/modules/sr/service";
import { freshDb, fundAccount, meta, superAdmin, TODAY } from "../helpers";
import type { AuthContext } from "@/server/auth/session";

const MIGRATION = "prisma/migrations/20261225000000_phase6_mirror_reversals/migration.sql";
const CHECK = "Every reversal entry is the exact opposite of the entry it reverses (accounts, parties, amounts); guard in place";
const REFUSED = /DMS_REVERSAL_NOT_MIRROR/;

let admin: AuthContext;
let cashId: string, c1: string, c2: string, repId: string;
let income: { id: string; je: string };

const failed = async () => (await runChecks(process.env.DATABASE_URL!)).filter((r) => !r.ok);
const newIncome = async () => {
  const cat = await prisma.incomeCategory.findFirstOrThrow({ where: { isActive: true } });
  const { id } = await recordExpenseIncome(admin, "INCOME", { date: TODAY, categoryId: cat.id, moneyAccountId: cashId, amount: "100" }, meta);
  return { id, je: (await prisma.income.findUniqueOrThrow({ where: { id } })).journalEntryId };
};
/** The original's lines with the sides exchanged, as the application writes them. */
const mirror = async (tx: Tx, je: string): Promise<JournalLineInput[]> =>
  (await tx.journalLine.findMany({ where: { journalEntryId: je }, orderBy: { lineNo: "asc" } })).map((l) => ({
    account: { id: l.accountId }, debit: l.credit.toString(), credit: l.debit.toString(),
    customerId: l.customerId, supplierId: l.supplierId, salesRepId: l.salesRepId, employeeId: l.employeeId }));
type Change = (lines: JournalLineInput[]) => JournalLineInput[];
const forge = async (tx: Tx, je: string, change: Change) => {
  const e = await postJournal(tx, { date: TODAY, source: "REVERSAL", sourceId: je, narration: "raw", userId: admin.user.id, reversalOfId: je, lines: change(await mirror(tx, je)) });
  await tx.journalEntry.update({ where: { id: je }, data: { status: "REVERSED" } });
  return e.id;
};
const forgeIncome = (x: { id: string; je: string }, change: Change) => withTx(async (tx) => {
  const reversalEntryId = await forge(tx, x.je, change);
  await tx.income.update({ where: { id: x.id }, data: { status: "REVERSED", reversalEntryId, reversedAt: new Date(), reversedById: admin.user.id, reversalReason: "raw" } });
  return reversalEntryId;
});
const amounts = (dr: string): Change => (ls) => ls.map((l) => ({ ...l, debit: Number(l.debit) ? dr : "0", credit: Number(l.credit) ? dr : "0" }));

beforeAll(async () => {
  await freshDb();
  admin = (await superAdmin()).auth;
  cashId = (await prisma.moneyAccount.findFirstOrThrow({ where: { kind: "CASH" } })).id;
  await fundAccount(cashId, "40000");
  const customer = (n: number) => prisma.customer.create({ data: { code: `C${n}`, name: `Store ${n}`, mobile: `0181111111${n}`, type: "WHOLESALE", defaultTier: "WHOLESALE" } });
  c1 = (await customer(1)).id;
  c2 = (await customer(2)).id;
  repId = (await createRep(admin, { name: "Kamal", type: "SR", mobile: "01911000001" }, meta)).id;
});
beforeEach(async () => { income = await newIncome(); });

describe("a reversal that is not the exact opposite", () => {
  const key = (k: string) => ({ key: k }) as JournalLineInput["account"];
  const cases: [string, Change][] = [
    ["a smaller amount", amounts("7")],
    ["a larger amount", amounts("250")],
    ["another account", (ls) => ls.map((l) => (Number(l.debit) ? { ...l, account: key("CAPITAL") } : l))],
    ["the same sides as the original", (ls) => ls.map((l) => ({ ...l, debit: l.credit, credit: l.debit }))],
    ["a line split in two", (ls) => ls.flatMap((l) => (Number(l.debit) ? [{ ...l, debit: "60" }, { ...l, debit: "40" }] : [l]))],
    ["a pair of lines added", (ls) => [...ls, { account: key("CAPITAL"), debit: "5" }, { account: key("CAPITAL"), credit: "5" }]],
    ["a party added", (ls) => ls.map((l) => ({ ...l, salesRepId: repId }))],
  ];
  it.each(cases)("is refused: %s", async (_name, change) => {
    await expect(forgeIncome(income, change)).rejects.toThrow(REFUSED);
    expect((await prisma.income.findUniqueOrThrow({ where: { id: income.id } })).status).toBe("POSTED");
  });

  it("is refused for a collection charged back to another customer", async () => {
    const { id } = await createCollection(admin, { date: TODAY, customerId: c1, moneyAccountId: cashId, amount: "150" }, meta);
    const { journalEntryId } = await prisma.salesPayment.findUniqueOrThrow({ where: { id } });
    await expect(withTx(async (tx) => {
      await forge(tx, journalEntryId, (ls) => ls.map((l) => (l.customerId ? { ...l, customerId: c2 } : l)));
      await tx.salesPayment.update({ where: { id }, data: { status: "REVERSED" } });
    })).rejects.toThrow(REFUSED);
  });

  it("names neither amounts nor parties in the message", async () => {
    const message = await forgeIncome(income, amounts("7")).then(() => "", (e: Error) => e.message);
    expect(message).toMatch(REFUSED);
    expect(message).not.toMatch(/\b7\b|100|Store/);
  });
});

describe("an exact reversal", () => {
  it("is accepted in any order of lines, and from the application itself", async () => {
    await forgeIncome(income, (ls) => [...ls].reverse()); // control: the forging helper is accepted when the lines are right
    expect((await reverseDocument(admin, "Income", (await newIncome()).id, { reason: "Entered twice" }, meta)).status).toBe("REVERSED");
    expect(await failed()).toEqual([]);
  });

  it("takes no further lines afterwards", async () => {
    const rev = await forgeIncome(income, (ls) => ls);
    const capital = (await prisma.chartOfAccount.findFirstOrThrow({ where: { systemKey: "CAPITAL" } })).id;
    await expect(withTx((tx) => tx.journalLine.createMany({ data: [["5", "0"], ["0", "5"]].map(([debit, credit], i) => (
      { journalEntryId: rev, lineNo: 10 + i, accountId: capital, debit, credit, date: new Date(`${TODAY}T00:00:00Z`) })) }))).rejects.toThrow(/DMS_JOURNAL_HEADER_MISMATCH/);
  });
});

describe("db:verify and the upgrade", () => {
  const guard = (to: "DISABLE" | "ENABLE") => ownerDb.$executeRawUnsafe(`ALTER TABLE "journal_entries" ${to} TRIGGER "jes_reversal_mirror"`);

  it("names a missing guard and the entry, and the migration stops on it without changing anything", async () => {
    await guard("DISABLE");
    expect((await failed()).map((r) => r.problems)).toEqual([["trigger jes_reversal_mirror on journal_entries is missing or disabled"]]);
    const rev = await forgeIncome(income, amounts("7"));
    await guard("ENABLE");
    const no = (await prisma.journalEntry.findUniqueOrThrow({ where: { id: rev } })).entryNo;
    const r = await failed();
    expect(r.map((x) => x.name)).toEqual([CHECK]);
    expect(r[0].problems).toHaveLength(1);
    expect(r[0].problems[0]).toContain(no);

    const before = await prisma.journalEntry.count();
    await expect(ownerDb.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`DROP FUNCTION dms_check_reversal_mirror, dms_is_mirror CASCADE`);
      await tx.$executeRawUnsafe(readFileSync(MIGRATION, "utf8"));
      throw new Error("NOT_STOPPED");
    })).rejects.toThrow(new RegExp(`DMS_REVERSAL_NOT_MIRROR: 1 [\\s\\S]*${no}`));
    expect(await prisma.journalEntry.count()).toBe(before);
    expect(await failed()).toEqual(r); // guard back in place, same single finding
  });
});
