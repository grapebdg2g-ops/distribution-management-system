import "server-only";
import { randomUUID } from "node:crypto";
import { prisma, withTx, Prisma, type Db, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { nextDocNumber } from "../../posting/numbering";
import { postJournal } from "../../posting/journal";
import { assertFundsAvailable } from "../../posting/funds";
import { assertNotFuture } from "../purchases/service";
import { decideApprovalIn, requestApprovalIn } from "../approvals/service";
import type { RepScope } from "./scope";
import { lockRep, repBalance } from "./ledger";
import { commissionPaymentSchema, commissionRuleSchema, commissionRuleUpdateSchema, statementCalcSchema } from "@/lib/validation/commission";
import { monthBounds, statementLines, type CommissionEvent, type CommissionEventKind, type CountedLine } from "@/lib/commission-calc";
import { D, dec, formatBDT, money, moneyStr } from "@/lib/money";
import { dbDateToISO, isoToDbDate, todayISO } from "@/lib/dates";
import type { RepType } from "@/generated/prisma/enums";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Phase 5 Step 4 — commission (docs/PHASE5_PLAN.md M3, §19 G1–G9).
 *
 *  - Rules (G6): one rate per SR/DSR, or a default per rep type, with effective dates; no overlap; managed with sr:EDIT;
 *    a rule used by a statement is never changed, only ended; never deleted.
 *  - Statements (P5-Q6, G1–G5, G9): one per rep and month, calculated only after the month has ended, in month order.
 *    Commission goes to the rep stamped on the invoice at its posting (B5, B6, C1), whoever collected. Lines come from
 *    src/lib/commission-calc.ts; each statement keeps the events it counted, so every posted statement can be recomputed.
 *  - Workflow (P5-Q8, B3, G7): calculate / recalculate / submit with sr:POST; approval by another user holding
 *    sr:APPROVE and accounting:APPROVE posts it in the approval's transaction: Dr 6800 / Cr 2300 (rep), dated the
 *    month's last day (a negative statement posts the mirror). A rejected statement returns to draft.
 *  - Payment (G7): Dr 2300 (rep) / Cr money account, sr:POST, never above the rep's Commission Payable, overdraw policy.
 * The database enforces the same (migration 20261220000600).
 */

export const COMMISSION_STATEMENT_ENTITY = "CommissionStatement";

// ───────────────────────────── Rules ─────────────────────────────

async function ruleUsage(db: Db, ruleId: string) {
  const r = await db.commissionStatementLine.aggregate({ where: { ruleId }, _max: { date: true }, _count: true });
  return { used: r._count > 0, lastDate: r._max.date ? dbDateToISO(r._max.date) : null };
}

function overlapError(e: unknown): never {
  if (e instanceof Error && /DMS_COMMISSION_OVERLAP/.test(e.message)) {
    throw new AppError("VALIDATION_ERROR", "Another commission rule already covers part of this period", { fieldErrors: { effectiveFrom: ["Overlaps another rule for the same SR / DSR or rep type"] } });
  }
  if (e instanceof Error && /DMS_COMMISSION_USED_PERIOD/.test(e.message)) {
    throw new AppError("VALIDATION_ERROR", "A submitted or posted commission statement of this SR / DSR already used another rule for part of this period", { fieldErrors: { effectiveFrom: ["Start after the last date already calculated with another rule"] } });
  }
  throw e;
}

export async function createRule(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(commissionRuleSchema, raw);
  if (v.repId) {
    const rep = await prisma.salesRepresentative.findUnique({ where: { id: v.repId } });
    if (!rep) throw new AppError("VALIDATION_ERROR", "SR / DSR not found", { fieldErrors: { repId: ["Not found"] } });
  }
  return withTx(async (tx) => {
    const r = await tx.commissionRule.create({
      data: {
        repId: v.repId, repType: v.repType as RepType | null, basis: "NET_COLLECTED_SALES", rate: v.rate,
        effectiveFrom: isoToDbDate(v.effectiveFrom), effectiveTo: v.effectiveTo ? isoToDbDate(v.effectiveTo) : null, note: v.note, createdById: actor.user.id,
      },
    }).catch(overlapError);
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "CommissionRule", entityId: r.id, after: { repId: v.repId, repType: v.repType, rate: v.rate, effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo, note: v.note }, ...meta });
    return { id: r.id };
  });
}

/** An unused rule may be corrected; a rule used by a statement may only be ended, not before the last date it was used for. */
export async function updateRule(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(commissionRuleUpdateSchema, raw);
  return withTx(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "commission_rules" WHERE "id" = ${id} FOR UPDATE`;
    const r = await tx.commissionRule.findUnique({ where: { id } });
    if (!r) throw notFound("Commission rule");
    const usage = await ruleUsage(tx, id);
    const before = { rate: r.rate.toString(), effectiveFrom: dbDateToISO(r.effectiveFrom), effectiveTo: r.effectiveTo ? dbDateToISO(r.effectiveTo) : null, note: r.note };
    if (usage.used) {
      const changesRate = v.rate !== undefined && !dec(v.rate).equals(dec(r.rate.toString()));
      const changesFrom = v.effectiveFrom !== undefined && v.effectiveFrom !== before.effectiveFrom;
      if (changesRate || changesFrom) throw rule("This rule is used by a commission statement, so its rate and start date never change. End it and add a new rule (G6).", { code: "RULE_USED" });
      if (v.effectiveTo !== undefined && v.effectiveTo !== before.effectiveTo) {
        if (r.effectiveTo) throw rule("This rule is used by a commission statement and has already been ended", { code: "RULE_USED" });
        if (!v.effectiveTo || v.effectiveTo < usage.lastDate!) {
          throw new AppError("VALIDATION_ERROR", `A used rule ends on or after ${usage.lastDate}, the last date a statement used it for`, { fieldErrors: { effectiveTo: [`On or after ${usage.lastDate}`] } });
        }
      }
    }
    const from = v.effectiveFrom ?? before.effectiveFrom;
    const to = v.effectiveTo === undefined ? before.effectiveTo : v.effectiveTo;
    if (to && to < from) throw new AppError("VALIDATION_ERROR", "Ends before it starts", { fieldErrors: { effectiveTo: ["Ends before it starts"] } });
    await tx.commissionRule.update({
      where: { id },
      data: { rate: v.rate ?? undefined, effectiveFrom: isoToDbDate(from), effectiveTo: to ? isoToDbDate(to) : null, note: v.note === undefined ? undefined : v.note },
    }).catch(overlapError);
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: "CommissionRule", entityId: id, before, after: { rate: v.rate ?? before.rate, effectiveFrom: from, effectiveTo: to, note: v.note === undefined ? before.note : v.note }, ...meta });
    return { id };
  });
}

export async function listRules(q: { repId?: string; repType?: string } = {}) {
  const rows = await prisma.commissionRule.findMany({
    where: { basis: "NET_COLLECTED_SALES", ...(q.repId ? { repId: q.repId } : {}), ...(q.repType === "SR" || q.repType === "DSR" ? { repId: null, repType: q.repType } : {}) },
    include: { rep: { select: { id: true, code: true, type: true, employee: { select: { name: true } } } } },
    orderBy: [{ repType: "asc" }, { repId: "asc" }, { effectiveFrom: "desc" }],
  });
  const usage = new Map((await prisma.commissionStatementLine.groupBy({ by: ["ruleId"], _max: { date: true } })).map((u) => [u.ruleId, u._max.date]));
  return rows.map((r) => ({ ...r, usedUntil: usage.get(r.id) ?? null }));
}

/** The rule in force for a rep on each date: the rep's own rule wins over its type's default (G3; dms_commission_rule). */
async function ruleResolver(db: Db, repId: string, repType: RepType) {
  const rules = await db.commissionRule.findMany({ where: { basis: "NET_COLLECTED_SALES", OR: [{ repId }, { repId: null, repType }] } });
  const live = (r: (typeof rules)[number], d: string) => dbDateToISO(r.effectiveFrom) <= d && (!r.effectiveTo || dbDateToISO(r.effectiveTo) >= d);
  return (d: string) => {
    const own = rules.filter((r) => r.repId === repId && live(r, d)).sort((a, b) => +b.effectiveFrom - +a.effectiveFrom)[0];
    const def = rules.filter((r) => r.repId === null && live(r, d)).sort((a, b) => +b.effectiveFrom - +a.effectiveFrom)[0];
    const r = own ?? def;
    return r ? { id: r.id, rate: r.rate.toString() } : null;
  };
}

// ───────────────────────────── Statements ─────────────────────────────

type SourceEvent = CommissionEvent & { eventKey: string; paymentId: string | null; returnId: string | null };

/** Every allocation, allocation reversal and posted return on the rep's posted invoices, dated up to `periodEnd`. */
async function sourceEvents(db: Db, repId: string, periodEnd: string): Promise<SourceEvent[]> {
  const alloc = await db.$queryRaw<{ paymentId: string; saleId: string; amount: string; date: Date; reversedOn: Date | null }[]>`
    SELECT a."paymentId", a."saleId", a."amount"::text AS amount, COALESCE(a."allocatedOn", p."date") AS date,
           (SELECT r."date" FROM "journal_entries" r WHERE r."reversalOfId" = p."journalEntryId") AS "reversedOn"
      FROM "sales_payment_allocations" a
      JOIN "sales_payments" p ON p."id" = a."paymentId"
      JOIN "sales" s ON s."id" = a."saleId"
     WHERE s."salesRepId" = ${repId} AND s."journalEntryId" IS NOT NULL
       AND COALESCE(a."allocatedOn", p."date") <= ${periodEnd}::date`;
  const rets = await db.$queryRaw<{ id: string; saleId: string; total: string; refund: string; date: Date }[]>`
    SELECT r."id", r."saleId", r."total"::text AS total, r."refundAmount"::text AS refund, r."date"
      FROM "sales_returns" r JOIN "sales" s ON s."id" = r."saleId"
     WHERE s."salesRepId" = ${repId} AND s."journalEntryId" IS NOT NULL AND r."status" = 'POSTED' AND r."date" <= ${periodEnd}::date`;
  const out: SourceEvent[] = [];
  for (const a of alloc) {
    out.push({ eventKey: `A:${a.paymentId}:${a.saleId}`, kind: "ALLOCATION", saleId: a.saleId, date: dbDateToISO(a.date), amount: a.amount, paymentId: a.paymentId, returnId: null });
    if (a.reversedOn && dbDateToISO(a.reversedOn) <= periodEnd) {
      out.push({ eventKey: `X:${a.paymentId}:${a.saleId}`, kind: "ALLOCATION_REVERSAL", saleId: a.saleId, date: dbDateToISO(a.reversedOn), amount: dec(a.amount).negated().toFixed(2), paymentId: a.paymentId, returnId: null });
    }
  }
  for (const r of rets) out.push({ eventKey: `R:${r.id}`, kind: "RETURN", saleId: r.saleId, date: dbDateToISO(r.date), amount: r.total, refund: r.refund, paymentId: null, returnId: r.id });
  return out;
}

/** Lines and new events of the rep's statement for a month, from everything posted so far (§19 G1–G5, G9). */
export async function computeStatement(db: Db, repId: string, month: string) {
  const { monthStart, periodEnd } = monthBounds(month);
  const rep = await db.salesRepresentative.findUniqueOrThrow({ where: { id: repId }, select: { type: true, code: true, employee: { select: { name: true } } } });
  const posted = await db.commissionStatement.findMany({ where: { repId, status: "POSTED" }, select: { id: true } });
  const postedIds = posted.map((p) => p.id);
  // A RETURN event's cash refund comes from its posted return (`refundAmount`, never changed after posting), so events
  // counted by earlier statements give the same value as when they were counted (G2 correction).
  const knownEvents = await db.commissionStatementEvent.findMany({ where: { statementId: { in: postedIds } }, include: { salesReturn: { select: { refundAmount: true } } } });
  const counted: CountedLine[] = (await db.commissionStatementLine.findMany({ where: { statementId: { in: postedIds } }, select: { saleId: true, date: true, base: true } }))
    .map((l) => ({ saleId: l.saleId, date: dbDateToISO(l.date), base: l.base.toString() }));
  const knownKeys = new Set(knownEvents.map((e) => e.eventKey));
  const fresh = (await sourceEvents(db, repId, periodEnd)).filter((e) => !knownKeys.has(e.eventKey));
  const events: CommissionEvent[] = [
    ...knownEvents.map((e) => ({ saleId: e.saleId, date: dbDateToISO(e.date), kind: e.kind as CommissionEventKind, amount: e.amount.toString(), refund: e.salesReturn?.refundAmount.toString() })),
    ...fresh,
  ];
  const saleIds = [...new Set(events.map((e) => e.saleId))];
  const sales = await db.$queryRaw<{ id: string; goods: string }[]>`
    SELECT "id", ("subtotal" - "invoiceDiscount")::text AS goods FROM "sales" WHERE "id" = ANY(${saleIds}::text[])`;
  const { lines, missingRuleDates } = statementLines({
    monthStart, periodEnd, sales: new Map(sales.map((s) => [s.id, { goodsValue: s.goods }])), events, counted,
    ruleAt: await ruleResolver(db, repId, rep.type),
  });
  return { monthStart, periodEnd, rep, fresh, lines, missingRuleDates };
}

function monthOf(d: Date) {
  return dbDateToISO(d).slice(0, 7);
}

async function lockStatement(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "commission_statements" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Commission statement");
  return tx.commissionStatement.findUniqueOrThrow({ where: { id } });
}

/** Calculate a month's statement for a rep, or recalculate its draft (sr:POST). */
export async function calculateStatement(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(statementCalcSchema, raw);
  const { monthStart, periodEnd } = monthBounds(v.month);
  if (periodEnd >= todayISO()) throw rule("A month's commission statement is calculated only after the month has ended (G4)", { code: "MONTH_NOT_ENDED" });
  return withTx(async (tx) => {
    await lockRep(tx, v.repId);
    let st = await tx.commissionStatement.findUnique({ where: { repId_month: { repId: v.repId, month: isoToDbDate(monthStart) } } });
    const recalculated = !!st;
    if (st && st.status !== "DRAFT") throw rule(`${st.statementNo} is ${st.status.toLowerCase()}; it is no longer recalculated`, { code: "STATEMENT_NOT_DRAFT" });
    if (!st) {
      const later = await tx.commissionStatement.findFirst({ where: { repId: v.repId, month: { gte: isoToDbDate(monthStart) } }, select: { statementNo: true } });
      if (later) throw rule(`This SR / DSR already has ${later.statementNo} for this or a later month; statements go in month order (G4)`, { code: "STATEMENT_ORDER" });
      const open = await tx.commissionStatement.findFirst({ where: { repId: v.repId, status: { not: "POSTED" } }, select: { statementNo: true, month: true } });
      if (open) throw rule(`${open.statementNo} (${monthOf(open.month)}) is not posted yet; finish it first (G4)`, { code: "STATEMENT_OPEN" });
    }
    const c = await computeStatement(tx, v.repId, v.month);
    if (c.missingRuleDates.length) {
      throw rule(`No commission rule for ${c.rep.employee.name} (${c.rep.code}) on ${c.missingRuleDates.join(", ")}. Add a rule for the SR / DSR or a default for its type first (G5).`, { code: "NO_COMMISSION_RULE", dates: c.missingRuleDates });
    }
    const base = c.lines.reduce((s, l) => s.plus(l.base), new D(0));
    const amount = c.lines.reduce((s, l) => s.plus(l.amount), new D(0));
    if (st) {
      await tx.commissionStatementLine.deleteMany({ where: { statementId: st.id } });
      await tx.commissionStatementEvent.deleteMany({ where: { statementId: st.id } });
    } else {
      st = await tx.commissionStatement.create({
        data: {
          statementNo: await nextDocNumber(tx, "COMMISSION_STATEMENT", periodEnd), repId: v.repId, month: isoToDbDate(monthStart), periodEnd: isoToDbDate(periodEnd),
          createdById: actor.user.id, calculatedById: actor.user.id,
        },
      });
    }
    const statementId = st.id;
    if (c.fresh.length) {
      await tx.commissionStatementEvent.createMany({
        data: c.fresh.map((e) => ({ statementId, eventKey: e.eventKey, kind: e.kind, saleId: e.saleId, date: isoToDbDate(e.date), paymentId: e.paymentId, returnId: e.returnId, amount: e.amount })),
      });
    }
    if (c.lines.length) {
      await tx.commissionStatementLine.createMany({
        data: c.lines.map((l) => ({ statementId, saleId: l.saleId, date: isoToDbDate(l.date), priorPeriod: l.priorPeriod, base: moneyStr(l.base), ruleId: l.ruleId, rate: l.rate, amount: moneyStr(l.amount) })),
      });
    }
    await tx.commissionStatement.update({ where: { id: statementId }, data: { base: moneyStr(base), amount: moneyStr(amount), calculatedById: actor.user.id } });
    await audit(tx, {
      userId: actor.user.id, action: recalculated ? "RECALCULATE" : "CALCULATE", entity: COMMISSION_STATEMENT_ENTITY, entityId: statementId,
      after: { statementNo: st.statementNo, repId: v.repId, month: v.month, base: moneyStr(base), amount: moneyStr(amount), lines: c.lines.length, events: c.fresh.length },
      ...meta,
    });
    return { id: statementId, statementNo: st.statementNo, base: moneyStr(base), amount: moneyStr(amount), lines: c.lines.length };
  });
}

/** Submit a draft for the independent approval (sr:POST; P5-Q8, B3). */
export async function submitStatement(actor: AuthContext, id: string, meta: Meta) {
  return withTx(async (tx) => {
    const st = await lockStatement(tx, id);
    if (st.status !== "DRAFT") throw rule(`${st.statementNo} is already ${st.status.toLowerCase()}`);
    const rep = await tx.salesRepresentative.findUniqueOrThrow({ where: { id: st.repId }, select: { code: true, employee: { select: { name: true } } } });
    const req = await requestApprovalIn(tx, actor, {
      type: "COMMISSION_STATEMENT", entity: COMMISSION_STATEMENT_ENTITY, entityId: id,
      reason: `Commission statement ${st.statementNo}: ${rep.employee.name} (${rep.code}), ${monthOf(st.month)}, ${formatBDT(moneyStr(dec(st.amount.toString())))} on a base of ${formatBDT(moneyStr(dec(st.base.toString())))}`,
      payload: { statementNo: st.statementNo, repId: st.repId, month: monthOf(st.month), base: st.base.toString(), amount: st.amount.toString() },
    }, meta);
    await tx.commissionStatement.update({ where: { id }, data: { status: "SUBMITTED", submittedById: actor.user.id, approvalId: req.id } });
    await audit(tx, { userId: actor.user.id, action: "SUBMIT", entity: COMMISSION_STATEMENT_ENTITY, entityId: id, after: { statementNo: st.statementNo, approvalId: req.id, amount: st.amount.toString() }, ...meta });
    return { id, status: "SUBMITTED" as const, approvalId: req.id };
  });
}

/** Approvals inbox: approve (posts the statement in the same transaction) or reject (back to draft). */
export async function decideStatement(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  return withTx(async (tx) => {
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    if (updated.entity !== COMMISSION_STATEMENT_ENTITY) throw new AppError("INTERNAL", "Not a commission statement request");
    const st = await lockStatement(tx, updated.entityId);
    if (st.status !== "SUBMITTED" || st.approvalId !== updated.id) throw rule(`${st.statementNo} is not waiting for this approval`);
    if (decision === "REJECTED") {
      await tx.commissionStatement.update({ where: { id: st.id }, data: { status: "DRAFT", submittedById: null, approvalId: null } });
      await audit(tx, { userId: actor.user.id, action: "REJECT", entity: COMMISSION_STATEMENT_ENTITY, entityId: st.id, after: { statementNo: st.statementNo, approvalId: updated.id, note }, ...meta });
      return updated;
    }
    const amount = dec(st.amount.toString());
    let journalEntryId: string | null = null;
    let entryNo: string | null = null;
    if (!amount.isZero()) {
      const rep = await tx.salesRepresentative.findUniqueOrThrow({ where: { id: st.repId }, select: { code: true, employee: { select: { name: true } } } });
      const abs = amount.abs();
      const je = await postJournal(tx, {
        date: dbDateToISO(st.periodEnd), source: "COMMISSION", sourceId: st.id, userId: actor.user.id, approvalRequestId: updated.id,
        narration: `Commission statement ${st.statementNo}: ${rep.employee.name} (${rep.code}), ${monthOf(st.month)}${amount.lt(0) ? " (net clawback)" : ""}`,
        lines: amount.gt(0)
          ? [{ account: { key: "COMMISSION_EXPENSE" }, debit: abs }, { account: { key: "COMMISSION_PAYABLE" }, credit: abs, salesRepId: st.repId }]
          : [{ account: { key: "COMMISSION_PAYABLE" }, debit: abs, salesRepId: st.repId }, { account: { key: "COMMISSION_EXPENSE" }, credit: abs }],
      });
      journalEntryId = je.id;
      entryNo = je.entryNo;
    }
    await tx.commissionStatement.update({ where: { id: st.id }, data: { status: "POSTED", decidedById: actor.user.id, journalEntryId } });
    await audit(tx, { userId: actor.user.id, action: "POST", entity: COMMISSION_STATEMENT_ENTITY, entityId: st.id, after: { statementNo: st.statementNo, amount: moneyStr(amount), entryNo, approvalId: updated.id, submittedById: st.submittedById }, ...meta });
    return updated;
  });
}

export type StatementListQuery = ListQuery & { status?: string; repId?: string; month?: string };

export async function listStatements(q: StatementListQuery, scope: RepScope = null) {
  const status = q.status === "DRAFT" || q.status === "SUBMITTED" || q.status === "POSTED" ? q.status : undefined;
  const where: Prisma.CommissionStatementWhereInput = {
    AND: [scope ? { repId: scope.repId } : {}, {
      ...(status ? { status } : {}),
      ...(q.repId ? { repId: q.repId } : {}),
      ...(q.month && /^\d{4}-\d{2}$/.test(q.month) ? { month: isoToDbDate(`${q.month}-01`) } : {}),
    }],
  };
  const [rows, total] = await Promise.all([
    prisma.commissionStatement.findMany({
      where, include: { rep: { select: { id: true, code: true, type: true, employee: { select: { name: true } } } }, journalEntry: { select: { entryNo: true } }, _count: { select: { lines: true } } },
      orderBy: [{ month: "desc" }, { statementNo: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.commissionStatement.count({ where }),
  ]);
  return { rows: await withNames(rows), total };
}

async function withNames<T extends { createdById: string; calculatedById: string; submittedById: string | null; decidedById: string | null }>(rows: T[]) {
  const ids = [...new Set(rows.flatMap((r) => [r.createdById, r.calculatedById, r.submittedById, r.decidedById]).filter((x): x is string => !!x))];
  const users = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const name = (id: string | null) => (id ? users.get(id) ?? "" : null);
  return rows.map((r) => ({ ...r, calculatedByName: name(r.calculatedById), submittedByName: name(r.submittedById), decidedByName: name(r.decidedById) }));
}

export async function getStatement(id: string, scope: RepScope = null) {
  const st = await prisma.commissionStatement.findUnique({
    where: { id },
    include: {
      rep: { select: { id: true, code: true, type: true, employee: { select: { name: true } } } },
      journalEntry: { select: { id: true, entryNo: true, date: true } },
      lines: { include: { sale: { select: { id: true, invoiceNo: true, date: true, customer: { select: { name: true } } } }, rule: { select: { repId: true, repType: true } } }, orderBy: [{ date: "asc" }] },
      events: { include: { sale: { select: { invoiceNo: true } }, payment: { select: { receiptNo: true } }, salesReturn: { select: { returnNo: true } } }, orderBy: [{ date: "asc" }] },
    },
  });
  if (!st || (scope && st.repId !== scope.repId)) throw notFound("Commission statement");
  const [named] = await withNames([st]);
  const pending = st.approvalId ? await prisma.approvalRequest.findUnique({ where: { id: st.approvalId }, select: { id: true, status: true, requestedById: true } }) : null;
  return { ...named, pending };
}

// ───────────────────────────── Payments ─────────────────────────────

export async function payCommission(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(commissionPaymentSchema, raw);
  assertNotFuture(v.date);
  const amount = money(dec(v.amount));
  return withTx(async (tx) => {
    await lockRep(tx, v.repId);
    const rep = await tx.salesRepresentative.findUniqueOrThrow({ where: { id: v.repId }, select: { code: true, employee: { select: { name: true } } } });
    const acc = await tx.moneyAccount.findUnique({ where: { id: v.moneyAccountId } });
    if (!acc || !acc.isActive) throw new AppError("VALIDATION_ERROR", "Select an active money account", { fieldErrors: { moneyAccountId: ["Select an active account"] } });
    const owed = await repBalance(tx, v.repId, "COMMISSION_PAYABLE");
    if (amount.gt(owed)) throw new AppError("VALIDATION_ERROR", `${rep.employee.name} is owed ${formatBDT(moneyStr(D.max(owed, 0)))} in commission; the payment cannot be more`, { fieldErrors: { amount: [`At most ${formatBDT(moneyStr(D.max(owed, 0)))}`] } });
    const id = randomUUID();
    await assertFundsAvailable(tx, actor, {
      date: v.date, outflows: [{ moneyAccountId: acc.id, amount }], document: `Commission payment to ${rep.employee.name}`,
      entity: "CommissionPayment", entityId: id, override: { reason: v.overdrawReason }, meta,
    });
    const paymentNo = await nextDocNumber(tx, "COMMISSION_PAYMENT", v.date);
    const je = await postJournal(tx, {
      date: v.date, source: "COMMISSION_PAYMENT", sourceId: id, userId: actor.user.id,
      narration: `Commission payment ${paymentNo} to ${rep.employee.name} (${rep.code})${v.reference ? ` (ref ${v.reference})` : ""}`,
      lines: [{ account: { key: "COMMISSION_PAYABLE" }, debit: amount, salesRepId: v.repId }, { account: { id: acc.coaId }, credit: amount }],
    });
    await tx.commissionPayment.create({
      data: { id, paymentNo, date: isoToDbDate(v.date), repId: v.repId, moneyAccountId: acc.id, amount: moneyStr(amount), reference: v.reference, note: v.note, createdById: actor.user.id, journalEntryId: je.id },
    });
    await audit(tx, { userId: actor.user.id, action: "CREATE", entity: "CommissionPayment", entityId: id, after: { paymentNo, repId: v.repId, date: v.date, amount: moneyStr(amount), moneyAccount: acc.name, entryNo: je.entryNo }, ...meta });
    return { id, paymentNo };
  });
}

export async function listCommissionPayments(q: ListQuery & { repId?: string }, scope: RepScope = null) {
  const where: Prisma.CommissionPaymentWhereInput = { AND: [scope ? { repId: scope.repId } : {}, q.repId ? { repId: q.repId } : {}] };
  const [rows, total] = await Promise.all([
    prisma.commissionPayment.findMany({
      where, include: { rep: { select: { id: true, code: true, employee: { select: { name: true } } } }, moneyAccount: { select: { name: true } }, journalEntry: { select: { entryNo: true } } },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.commissionPayment.count({ where }),
  ]);
  const users = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  return { rows: rows.map((r) => ({ ...r, createdByName: users.get(r.createdById) ?? "" })), total };
}

/** Who may do what on the commission screens (pages and API share it). */
export function commissionRights(auth: AuthContext, scope: RepScope) {
  return {
    manageRules: !scope && can(auth, "sr", "EDIT"),
    post: !scope && can(auth, "sr", "POST"),
    approve: !scope && can(auth, "sr", "APPROVE") && can(auth, "accounting", "APPROVE"),
  };
}

export function assertNotScoped(scope: RepScope) {
  if (scope) throw forbidden("SR / DSR accounts see their own commission statements only");
}
