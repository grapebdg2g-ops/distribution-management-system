import "server-only";
import type { Db, Tx } from "../db";
import { AppError } from "../errors";
import { DOC_TYPES, fyCode, type DocType } from "@/lib/settings-registry";
import { dbDateToISO } from "@/lib/dates";
import { openFinancialYearFor } from "./period";

export function defaultPrefix(docType: DocType, fy: { startDate: Date; endDate: Date }) {
  return `${DOC_TYPES[docType].prefix}-${fyCode(dbDateToISO(fy.startDate), dbDateToISO(fy.endDate))}-`;
}

/** Create any missing sequences for a financial year (idempotent). */
export async function ensureSequences(db: Db, fy: { id: string; startDate: Date; endDate: Date }) {
  for (const docType of Object.keys(DOC_TYPES) as DocType[]) {
    await db.documentSequence.upsert({
      where: { docType_financialYearId: { docType, financialYearId: fy.id } },
      create: { docType, financialYearId: fy.id, prefix: defaultPrefix(docType, fy) },
      update: {},
    });
  }
}

/**
 * Admin change of prefix / padding / next number. The row is locked so it cannot race a posting,
 * and numbering may only move forward (numbers already issued are never reused).
 */
export async function reconfigureSequence(tx: Tx, id: string, data: { prefix: string; padding: number; nextNumber: number }) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "document_sequences" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw new AppError("NOT_FOUND", "Sequence not found");
  const before = await tx.documentSequence.findUniqueOrThrow({ where: { id } });
  if (data.nextNumber < before.nextNumber) {
    throw new AppError("VALIDATION_ERROR", `Next number cannot go back below ${before.nextNumber} (numbers already issued)`, { fieldErrors: { nextNumber: [`Must be at least ${before.nextNumber}`] } });
  }
  const after = await tx.documentSequence.update({ where: { id }, data });
  return { before, after };
}

/**
 * Lock a sequence row until the end of the transaction. A posting that writes a second document after its own journal entry (payment
 * at sale, payment with a purchase) locks that document's sequence BEFORE the journal entry: JOURNAL is always the last sequence
 * locked, so it cannot deadlock with a posting of the second document alone.
 */
export async function lockSequence(tx: Tx, docType: DocType, dateISO: string, opts: { allowLocked?: boolean } = {}) {
  const fy = await openFinancialYearFor(tx, dateISO, opts);
  const find = () => tx.$queryRaw<{ id: string; prefix: string; nextNumber: number; padding: number }[]>`
    SELECT "id", "prefix", "nextNumber", "padding" FROM "document_sequences"
    WHERE "docType" = ${docType} AND "financialYearId" = ${fy.id}
    FOR UPDATE`;
  let rows = await find();
  if (!rows.length) {
    await ensureSequences(tx, fy);
    rows = await find();
  }
  if (!rows[0]) throw new AppError("INTERNAL", `Missing sequence ${docType}`);
  return rows[0];
}

/**
 * Gap-free document number. MUST run inside the posting transaction: the sequence row is
 * locked FOR UPDATE, so concurrent postings serialize and a rollback releases the number.
 */
export async function nextDocNumber(tx: Tx, docType: DocType, dateISO: string, opts: { allowLocked?: boolean } = {}): Promise<string> {
  const seq = await lockSequence(tx, docType, dateISO, opts);
  await tx.documentSequence.update({ where: { id: seq.id }, data: { nextNumber: seq.nextNumber + 1 } });
  return `${seq.prefix}${String(seq.nextNumber).padStart(seq.padding, "0")}`;
}
