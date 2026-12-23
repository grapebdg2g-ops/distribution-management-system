import "server-only";
import { prisma, type Db, type Tx } from "../../db";
import { AppError, notFound } from "../../errors";
import { audit } from "../../audit";
import type { AuthContext } from "../../auth/session";
import type { RepScope } from "./scope";
import { D, dec, moneyStr, type Dec } from "@/lib/money";
import { dbDateToISO } from "@/lib/dates";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * SR/DSR sub-ledgers (plan M1 "Rep statement", M2): 1250 SR/DSR Receivable (debit − credit: cash the rep holds) and
 * 2300 Commission Payable (credit − debit: commission owed to the rep), always from journal lines, never stored.
 */
export type RepAccountKey = "SR_RECEIVABLE" | "COMMISSION_PAYABLE";

export async function repBalance(db: Db | Tx, repId: string, key: RepAccountKey): Promise<Dec> {
  const [r] = await db.$queryRaw<{ bal: string }[]>`
    SELECT COALESCE(SUM(CASE WHEN ${key} = 'SR_RECEIVABLE' THEN l."debit" - l."credit" ELSE l."credit" - l."debit" END), 0)::text AS bal
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
    WHERE l."salesRepId" = ${repId} AND c."systemKey" = ${key}`;
  return dec(r.bal);
}

/** Lock the rep row so balance checks and postings for one rep run one after the other. */
export async function lockRep(tx: Tx, repId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "sales_representatives" WHERE "id" = ${repId} FOR UPDATE`;
  if (!rows.length) throw notFound("SR / DSR");
}

/** Balances of every rep (or one), for lists and the dashboard. */
export async function repBalances() {
  const rows = await prisma.$queryRaw<{ repId: string; receivable: string; commission: string }[]>`
    SELECT l."salesRepId" AS "repId",
      COALESCE(SUM(CASE WHEN c."systemKey" = 'SR_RECEIVABLE' THEN l."debit" - l."credit" END), 0)::text AS receivable,
      COALESCE(SUM(CASE WHEN c."systemKey" = 'COMMISSION_PAYABLE' THEN l."credit" - l."debit" END), 0)::text AS commission
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
    WHERE l."salesRepId" IS NOT NULL AND c."systemKey" IN ('SR_RECEIVABLE', 'COMMISSION_PAYABLE')
    GROUP BY l."salesRepId"`;
  const map = new Map(rows.map((r) => [r.repId, { receivable: r.receivable, commission: r.commission }]));
  return (id: string) => map.get(id) ?? { receivable: "0.00", commission: "0.00" };
}

export type RepStatementLine = { date: string; entryNo: string; source: string; narration: string; debit: string; credit: string; balance: string };

/** Statement of one rep on 1250 or 2300 between two dates, with the opening balance (self-service: own rep only). */
export async function repStatement(repId: string, key: RepAccountKey, range: { from?: string; to?: string }, scope: RepScope = null, limit = 2000) {
  if (scope && scope.repId !== repId) throw notFound("SR / DSR");
  const rep = await prisma.salesRepresentative.findUnique({ where: { id: repId }, select: { id: true } });
  if (!rep) throw notFound("SR / DSR");
  const sign = key === "SR_RECEIVABLE" ? 1 : -1;
  const from = range.from ?? "1900-01-01";
  const to = range.to ?? "9999-12-31";
  const [open] = await prisma.$queryRaw<{ bal: string }[]>`
    SELECT COALESCE(SUM(l."debit" - l."credit"), 0)::text AS bal
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
    WHERE l."salesRepId" = ${repId} AND c."systemKey" = ${key} AND l."date" < ${from}::date`;
  const rows = await prisma.$queryRaw<{ date: Date; entryNo: string; source: string; narration: string; debit: string; credit: string }[]>`
    SELECT l."date", e."entryNo", e."source"::text AS source, e."narration", l."debit"::text AS debit, l."credit"::text AS credit
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId" JOIN "journal_entries" e ON e."id" = l."journalEntryId"
    WHERE l."salesRepId" = ${repId} AND c."systemKey" = ${key} AND l."date" BETWEEN ${from}::date AND ${to}::date
    ORDER BY l."date", e."createdAt", e."entryNo" LIMIT ${limit}`;
  let bal: Dec = dec(open.bal).times(sign);
  const opening = moneyStr(bal);
  const lines: RepStatementLine[] = rows.map((r) => {
    bal = bal.plus(dec(r.debit).minus(dec(r.credit)).times(sign));
    return { date: dbDateToISO(r.date), entryNo: r.entryNo, source: r.source, narration: r.narration, debit: moneyStr(dec(r.debit)), credit: moneyStr(dec(r.credit)), balance: moneyStr(bal) };
  });
  const totals = rows.reduce((t, r) => ({ debit: t.debit.plus(dec(r.debit)), credit: t.credit.plus(dec(r.credit)) }), { debit: new D(0), credit: new D(0) });
  return { opening, closing: moneyStr(bal), debit: moneyStr(totals.debit), credit: moneyStr(totals.credit), lines, truncated: rows.length >= limit };
}

/**
 * Record a refused attempt (E1, F1: "every attempt, including refused ones, audited") in its own transaction, so it
 * survives the rollback of the refused action, then rethrow the refusal.
 */
export async function auditRefusal<T>(actor: AuthContext, a: { action: string; entity: string; entityId: string; details?: Record<string, unknown> }, meta: Meta, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AppError && (e.code === "FORBIDDEN" || e.code === "BUSINESS_RULE")) {
      await audit(prisma, { userId: actor.user.id, action: a.action, entity: a.entity, entityId: a.entityId, after: { refused: e.message, ...(a.details ?? {}) }, ...meta }).catch(() => undefined);
    }
    throw e;
  }
}
