import "server-only";
import { prisma, withTx, type Db, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import { reverseJournal } from "../../posting/journal";
import { assertFundsAvailable } from "../../posting/funds";
import { isPeriodOpen } from "../../posting/period";
import { getSettings } from "../settings/service";
import { decideApprovalIn, requestApproval } from "../approvals/service";
import { reasonSchema } from "@/lib/validation/accounting";
import { D, dec, formatBDT, money, moneyStr, type Dec } from "@/lib/money";
import { dbDateToISO, todayISO } from "@/lib/dates";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Reversal of Phase 4 accounting documents (M5; owner decisions D7, D8).
 *
 *  - A reason is always required; only `accounting:APPROVE` users reverse or ask for a reversal.
 *  - Amount ≤ the approval threshold (setting posting.journalApprovalThreshold, C2): reversed at once.
 *  - Amount > the threshold: a REVERSAL approval request; another `accounting:APPROVE` user decides
 *    (maker ≠ checker) and the reversal posts in the same transaction as the approval.
 *  - Date (D8), worked out when the reversal posts: the original date while its period is open,
 *    otherwise today.
 *  - Money paid out by the reversal (credits to cash, bank or mobile accounts) follows the overdraw policy.
 *
 * The database checks the same on every reversal entry (migration 20261219000100). Phase 1–3 documents
 * keep their own reversal rules (D7).
 */

export type ReversibleKind = "Voucher" | "Expense" | "Income" | "JournalEntry";

interface Target { kind: ReversibleKind; id: string; docNo: string; amount: Dec; journalEntryId: string; date: string }

const TABLE: Record<ReversibleKind, string> = { Voucher: "transactions", Expense: "expenses", Income: "incomes", JournalEntry: "journal_entries" };
const LABEL: Record<ReversibleKind, string> = { Voucher: "Voucher", Expense: "Expense", Income: "Income", JournalEntry: "Opening balance entry" };

async function loadTarget(db: Db | Tx, kind: ReversibleKind, id: string, lock: boolean): Promise<Target> {
  if (lock) {
    // Table names come from the fixed map above, never from input.
    const rows = await (db as Tx).$queryRawUnsafe<{ id: string }[]>(`SELECT "id" FROM "${TABLE[kind]}" WHERE "id" = $1 FOR UPDATE`, id);
    if (!rows.length) throw notFound(LABEL[kind]);
  }
  let t: { no: string | null; amount: { toString(): string }; journalEntryId: string | null; date: Date; status: string } | null;
  if (kind === "Expense") {
    const e = await db.expense.findUnique({ where: { id } });
    t = e && { no: e.expenseNo, amount: e.amount, journalEntryId: e.journalEntryId, date: e.date, status: e.status };
  } else if (kind === "Income") {
    const e = await db.income.findUnique({ where: { id } });
    t = e && { no: e.incomeNo, amount: e.amount, journalEntryId: e.journalEntryId, date: e.date, status: e.status };
  } else if (kind === "JournalEntry") {
    // M6: only the opening-balance entries of customer, supplier and cash/bank imports. Opening stock
    // carries stock movements and is corrected only through stock adjustments (D12).
    const e = await db.journalEntry.findUnique({ where: { id }, include: { _count: { select: { stockMovements: true } } } });
    if (e && (e.source !== "OPENING_BALANCE" || e.reversalOfId)) throw notFound(LABEL[kind]);
    if (e && e._count.stockMovements > 0) throw rule("Opening stock cannot be reversed here: correct it with a stock adjustment");
    t = e && { no: e.entryNo, amount: e.totalDebit, journalEntryId: e.id, date: e.date, status: e.status };
  } else {
    const v = await db.voucher.findUnique({ where: { id } });
    t = v && { no: v.voucherNo, amount: v.amount, journalEntryId: v.journalEntryId, date: v.date, status: v.status };
  }
  if (!t) throw notFound(LABEL[kind]);
  if (t.status === "REVERSED") throw rule(`${t.no} is already reversed`);
  if (t.status !== "POSTED" || !t.journalEntryId || !t.no) throw rule("Only a posted document can be reversed");
  return { kind, id, docNo: t.no, amount: dec(t.amount.toString()), journalEntryId: t.journalEntryId, date: dbDateToISO(t.date) };
}

export async function approvalThreshold(db: Db | Tx) {
  return money((await getSettings(db))["posting.journalApprovalThreshold"]);
}

/** D8: the original date while its period is open, otherwise today. */
export async function reversalDate(db: Db | Tx, originalISO: string) {
  return (await isPeriodOpen(db, originalISO)) ? originalISO : todayISO();
}

function assertCanReverse(actor: AuthContext) {
  if (!can(actor, "accounting", "APPROVE")) throw forbidden("Reversing accounting documents needs the accounting approve permission");
}

async function pendingReversal(db: Db | Tx, kind: ReversibleKind, id: string) {
  return db.approvalRequest.findFirst({ where: { type: "REVERSAL", entity: kind, entityId: id, status: "PENDING" } });
}

export type ReverseResult =
  | { status: "REVERSED"; id: string; reversalEntryId: string; date: string }
  | { status: "PENDING_APPROVAL"; id: string; approvalId: string; threshold: string };

/** Reverse now (≤ threshold) or ask for approval (> threshold). */
export async function reverseDocument(actor: AuthContext, kind: ReversibleKind, id: string, raw: unknown, meta: Meta): Promise<ReverseResult> {
  assertCanReverse(actor);
  const v = parseInput(reasonSchema, raw);
  const t = await loadTarget(prisma, kind, id, false);
  if (await pendingReversal(prisma, kind, id)) throw rule(`A reversal of ${t.docNo} is already waiting for approval`);
  const threshold = await approvalThreshold(prisma);
  if (t.amount.gt(threshold)) {
    const r = await requestApproval(actor, {
      type: "REVERSAL", entity: kind, entityId: id,
      reason: `Reverse ${t.docNo} (${formatBDT(moneyStr(t.amount))}): ${v.reason}`,
      payload: { reason: v.reason, overdrawReason: v.overdraw?.reason ?? null, amount: moneyStr(t.amount), docNo: t.docNo },
    }, meta);
    return { status: "PENDING_APPROVAL", id, approvalId: r.id, threshold: moneyStr(threshold) };
  }
  return withTx(async (tx) => {
    const done = await applyReversal(tx, actor, kind, id, { reason: v.reason, overdrawReason: v.overdraw?.reason ?? null, approvalRequestId: null }, meta);
    return { status: "REVERSED" as const, id, ...done };
  });
}

/** Post the reversal entry and mark the document REVERSED (inside the caller's transaction). */
export async function applyReversal(
  tx: Tx, actor: AuthContext, kind: ReversibleKind, id: string,
  opts: { reason: string; overdrawReason: string | null; approvalRequestId: string | null }, meta: Meta,
) {
  const t = await loadTarget(tx, kind, id, true);
  const threshold = await approvalThreshold(tx);
  if (t.amount.gt(threshold) && !opts.approvalRequestId) {
    throw new AppError("BUSINESS_RULE", `Reversals above ${formatBDT(moneyStr(threshold))} need approval by another user`, { code: "APPROVAL_REQUIRED" });
  }
  const date = await reversalDate(tx, t.date);

  // Money leaving a cash / bank / mobile account through the reversal: the original debits on those accounts.
  const lines = await tx.journalLine.findMany({ where: { journalEntryId: t.journalEntryId, debit: { gt: 0 } }, select: { accountId: true, debit: true } });
  const moneyAccounts = await tx.moneyAccount.findMany({ where: { coaId: { in: lines.map((l) => l.accountId) } }, select: { id: true, coaId: true } });
  const byCoa = new Map(moneyAccounts.map((m) => [m.coaId, m.id]));
  const outflows = lines.filter((l) => byCoa.has(l.accountId)).map((l) => ({ moneyAccountId: byCoa.get(l.accountId)!, amount: money(dec(l.debit.toString())) }));
  if (outflows.length) {
    await assertFundsAvailable(tx, actor, {
      date, outflows, document: `Reversal of ${t.docNo}`, entity: kind, entityId: id,
      override: { reason: opts.overdrawReason }, meta,
    });
  }

  const reversal = await reverseJournal(tx, t.journalEntryId, { date, reason: `${t.docNo} reversed: ${opts.reason}`, userId: actor.user.id, approvalRequestId: opts.approvalRequestId });
  const data = { status: "REVERSED" as const, reversalEntryId: reversal.id, reversedAt: new Date(), reversedById: actor.user.id, reversalReason: opts.reason, reversalApprovalId: opts.approvalRequestId };
  if (kind === "Expense") await tx.expense.update({ where: { id }, data });
  else if (kind === "Income") await tx.income.update({ where: { id }, data });
  else if (kind === "Voucher") await tx.voucher.update({ where: { id }, data });
  else {
    // The entry itself is now REVERSED (reverseJournal). Clear the informational opening figures of the
    // customers / suppliers it carried, so a corrected import can bring them in again.
    const parties = await tx.journalLine.findMany({ where: { journalEntryId: id }, select: { customerId: true, supplierId: true } });
    const cleared = { openingBalance: "0", openingBalanceDate: null }; // matches the ledger now (migration 20261219000600)
    const customerIds = parties.map((p) => p.customerId).filter((x): x is string => !!x);
    const supplierIds = parties.map((p) => p.supplierId).filter((x): x is string => !!x);
    if (customerIds.length) await tx.customer.updateMany({ where: { id: { in: customerIds } }, data: cleared });
    if (supplierIds.length) await tx.supplier.updateMany({ where: { id: { in: supplierIds } }, data: cleared });
  }
  await audit(tx, { userId: actor.user.id, action: "REVERSE", entity: kind, entityId: id, after: { docNo: t.docNo, date, reason: opts.reason, reversalEntryNo: reversal.entryNo, approvalRequestId: opts.approvalRequestId }, ...meta });
  return { reversalEntryId: reversal.id, date };
}

/** Approvals screen: decide a REVERSAL request; on approval the reversal posts in the same transaction. */
export async function decideReversal(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  return withTx(async (tx) => {
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    if (decision === "APPROVED") {
      const payload = (updated.payload ?? {}) as { reason?: string; overdrawReason?: string | null };
      await applyReversal(tx, actor, updated.entity as ReversibleKind, updated.entityId, {
        reason: payload.reason || updated.reason, overdrawReason: payload.overdrawReason ?? null, approvalRequestId: updated.id,
      }, meta);
    }
    return updated;
  });
}

export const REVERSIBLE_ENTITIES = new Set<string>(["Voucher", "Expense", "Income", "JournalEntry"]);

/** What the document page shows about reversal: whether it needs approval and any waiting request. */
export async function reversalInfo(kind: ReversibleKind, id: string, amount: { toString(): string }) {
  const [threshold, pending] = await Promise.all([approvalThreshold(prisma), pendingReversal(prisma, kind, id)]);
  return { needsApproval: dec(amount.toString()).gt(threshold), threshold: moneyStr(threshold), pendingApprovalId: pending?.id ?? null, zero: moneyStr(new D(0)) };
}
