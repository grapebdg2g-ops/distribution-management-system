import "server-only";
import type { Tx } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { dec, money, moneyStr, D, type DecimalInput } from "@/lib/money";
import { isValidISODate, isoToDbDate, dbDateToISO } from "@/lib/dates";
import type { JournalSource } from "@/generated/prisma/enums";
import { ACCOUNTING_DOC_SOURCES, INVENTORY_POSTING_SOURCES, PARTY_REQUIRED, PAYROLL_PAYABLE_SOURCES, REP_ACCOUNT_SOURCES, SALARY_SOURCES, type SystemAccountKey } from "./accounts";
import { openFinancialYearFor } from "./period";
import { nextDocNumber } from "./numbering";

export interface JournalLineInput {
  /** Either a system account key or a chart-of-accounts id. */
  account: { key: SystemAccountKey } | { id: string };
  debit?: DecimalInput;
  credit?: DecimalInput;
  customerId?: string | null;
  supplierId?: string | null;
  salesRepId?: string | null;
  employeeId?: string | null;
  memo?: string | null;
}

export interface JournalInput {
  date: string; // YYYY-MM-DD (Asia/Dhaka business date)
  source: JournalSource;
  sourceId?: string | null;
  narration: string;
  lines: JournalLineInput[];
  userId: string;
  reversalOfId?: string | null;
  /** Phase 4: the approval that allows this entry (large / Opening-Equity JV, large reversal, year-end close). */
  approvalRequestId?: string | null;
}

/**
 * Post a balanced journal entry. The ONLY way journal lines are created.
 * Must be called inside a transaction together with the document that causes it.
 */
export async function postJournal(tx: Tx, input: JournalInput) {
  if (!isValidISODate(input.date)) throw new AppError("VALIDATION_ERROR", "Invalid journal date");
  if (!input.narration?.trim()) throw new AppError("VALIDATION_ERROR", "Narration is required");
  if (input.lines.length < 2) throw new AppError("UNBALANCED_JOURNAL", "A journal entry needs at least two lines");

  // Only the year-end closing entry may be dated inside the locked period (the database requires its approved close).
  const allowLocked = input.source === "YEAR_END_CLOSE";
  const fy = await openFinancialYearFor(tx, input.date, { allowLocked });

  // Resolve accounts once.
  const keys = [...new Set(input.lines.flatMap((l) => ("key" in l.account ? [l.account.key] : [])))];
  const ids = [...new Set(input.lines.flatMap((l) => ("id" in l.account ? [l.account.id] : [])))];
  const accounts = await tx.chartOfAccount.findMany({ where: { OR: [{ systemKey: { in: keys } }, { id: { in: ids } }] } });
  const byKey = new Map(accounts.filter((a) => a.systemKey).map((a) => [a.systemKey as string, a]));
  const byId = new Map(accounts.map((a) => [a.id, a]));

  let totalDr = new D(0);
  let totalCr = new D(0);
  const lines = input.lines.map((l, i) => {
    const acc = "key" in l.account ? byKey.get(l.account.key) : byId.get(l.account.id);
    if (!acc) throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: account not found`);
    if (acc.isGroup) throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: "${acc.name}" is a group account and cannot be posted to`);
    if (!acc.isActive) throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: "${acc.name}" is inactive`);
    const dr = money(dec(l.debit ?? 0));
    const cr = money(dec(l.credit ?? 0));
    if (dr.lt(0) || cr.lt(0)) throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: amounts cannot be negative`);
    if (dr.isZero() === cr.isZero()) throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: enter either a debit or a credit`);
    if (acc.systemKey === "INVENTORY" && !INVENTORY_POSTING_SOURCES.includes(input.source)) {
      throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: "${acc.name}" is a control account. Stock value changes only through purchases, returns, stock adjustments, opening stock and sales.`);
    }
    const repSources = acc.systemKey ? REP_ACCOUNT_SOURCES[acc.systemKey as SystemAccountKey] : undefined;
    // Vouchers, expenses and income keep their Phase 4 refusal (D10: services and migration 20261219000100).
    if (repSources && !repSources.includes(input.source) && !ACCOUNTING_DOC_SOURCES.includes(input.source)) {
      throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: "${acc.name}" is posted only by the SR/DSR collection, deposit, write-off, commission and offset documents.`);
    }
    if (acc.systemKey === "PAYROLL_PAYABLE" && !PAYROLL_PAYABLE_SOURCES.includes(input.source)) {
      throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: "${acc.name}" is posted only by salary sheets, salary payments and their reversals.`);
    }
    const party = acc.systemKey ? PARTY_REQUIRED[acc.systemKey as SystemAccountKey] : undefined;
    if (party === "employeeId" && !l.employeeId) throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: "${acc.name}" requires an employee`);
    if (party && party !== "employeeId" && !l[party]) throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: "${acc.name}" requires a ${party.replace("Id", "")}`);
    if (SALARY_SOURCES.includes(input.source) && !l.employeeId) {
      throw new AppError("VALIDATION_ERROR", `Line ${i + 1}: every line of a salary journal must name the employee`);
    }
    totalDr = totalDr.plus(dr);
    totalCr = totalCr.plus(cr);
    return { acc, dr, cr, l };
  });

  if (!totalDr.equals(totalCr)) {
    throw new AppError("UNBALANCED_JOURNAL", `Debits (${totalDr.toFixed(2)}) must equal credits (${totalCr.toFixed(2)})`);
  }

  const entryNo = await nextDocNumber(tx, "JOURNAL", input.date, { allowLocked });
  const date = isoToDbDate(input.date);
  const entry = await tx.journalEntry.create({
    data: {
      entryNo,
      date,
      financialYearId: fy.id,
      source: input.source,
      sourceId: input.sourceId ?? null,
      narration: input.narration.trim(),
      totalDebit: moneyStr(totalDr),
      totalCredit: moneyStr(totalCr),
      reversalOfId: input.reversalOfId ?? null,
      approvalRequestId: input.approvalRequestId ?? null,
      createdById: input.userId,
    },
  });
  await tx.journalLine.createMany({
    data: lines.map(({ acc, dr, cr, l }, i) => ({
      journalEntryId: entry.id,
      lineNo: i + 1,
      accountId: acc.id,
      debit: moneyStr(dr),
      credit: moneyStr(cr),
      customerId: l.customerId ?? null,
      supplierId: l.supplierId ?? null,
      salesRepId: l.salesRepId ?? null,
      employeeId: l.employeeId ?? null,
      memo: l.memo ?? null,
      date,
    })),
  });
  return entry;
}

/**
 * Reverse a posted entry: equal and opposite lines dated `date`, original marked REVERSED.
 * Posted entries are never edited or deleted.
 */
export async function reverseJournal(tx: Tx, entryId: string, opts: { date: string; reason: string; userId: string; approvalRequestId?: string | null }) {
  if (!opts.reason?.trim()) throw new AppError("VALIDATION_ERROR", "A reason is required to reverse an entry");
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "journal_entries" WHERE "id" = ${entryId} FOR UPDATE`;
  if (!rows.length) throw new AppError("NOT_FOUND", "Journal entry not found");
  const orig = await tx.journalEntry.findUniqueOrThrow({ where: { id: entryId }, include: { lines: { orderBy: { lineNo: "asc" } } } });
  if (orig.status === "REVERSED") throw new AppError("CONFLICT", `Entry ${orig.entryNo} is already reversed`);
  if (orig.reversalOfId) throw new AppError("CONFLICT", "A reversal entry cannot itself be reversed; post a new entry instead");
  // Step 9: nothing in a closed financial year is reversed (the database refuses the same).
  const origYear = await tx.financialYear.findUniqueOrThrow({ where: { id: orig.financialYearId }, select: { name: true, isClosed: true } });
  if (origYear.isClosed) throw new AppError("PERIOD_CLOSED", `${orig.entryNo} belongs to ${origYear.name}, which is closed; it cannot be reversed`, { code: "PERIOD_LOCKED" });
  if (opts.date < dbDateToISO(orig.date)) throw new AppError("VALIDATION_ERROR", "Reversal date cannot be before the original entry date");

  const reversal = await postJournal(tx, {
    date: opts.date,
    source: "REVERSAL",
    sourceId: orig.id,
    narration: `Reversal of ${orig.entryNo}: ${opts.reason.trim()}`,
    userId: opts.userId,
    reversalOfId: orig.id,
    approvalRequestId: opts.approvalRequestId ?? null,
    lines: orig.lines.map((l) => ({
      account: { id: l.accountId },
      debit: l.credit.toString(),
      credit: l.debit.toString(),
      customerId: l.customerId,
      supplierId: l.supplierId,
      salesRepId: l.salesRepId,
      employeeId: l.employeeId,
      memo: l.memo,
    })),
  });
  await tx.journalEntry.update({ where: { id: orig.id }, data: { status: "REVERSED" } });
  await audit(tx, { userId: opts.userId, action: "REVERSE", entity: "JournalEntry", entityId: orig.id, after: { reversalId: reversal.id, reason: opts.reason } });
  return reversal;
}
