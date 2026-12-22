import "server-only";
import { prisma, withTx, type Db } from "../../db";
import { AppError, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import type { RepScope } from "./scope";
import { postedAllocations, postedInvoices, postedReturns } from "./posted-activity";
import { MAX_RANGE_MONTHS, targetCreateSchema, targetDetailSchema, targetQuerySchema, targetUpdateSchema } from "@/lib/validation/targets";
import {
  achievementByMonth, achievementLines, achievementPercent, achievementVariance, monthLabel, monthStartEnd, monthsBetween, type AchievementLine, type TargetProgress,
} from "@/lib/target-calc";
import { D, dec, moneyStr, sum } from "@/lib/money";
import { dbDateToISO, isoToDbDate, todayISO } from "@/lib/dates";
import type { Prisma } from "@/generated/prisma/client";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Phase 5 Step 5 — targets and performance (docs/PHASE5_PLAN.md M4; docs/PHASE5_STEP5_PLAN.md, owner decisions T1–T15, U1–U5).
 *
 *  - One sales and one collection target per SR/DSR and calendar month, amounts ≥ 0; set and changed with sr:EDIT
 *    (T3), no second-person approval (T3b); never deleted, zero instead (T5); a new target only for an active rep (T8),
 *    an existing one stays editable while unfrozen (U4); any unfrozen month, past or future (T6).
 *  - Frozen once the rep's commission statement of that month is POSTED (P5-Q10, T4): no new target, no change (T5).
 *    The database checks it when the row is written and again at commit (migration 20261220000700).
 *  - Achievement is computed from posted documents through the shared query layer (posted-activity.ts), never stored
 *    (src/lib/target-calc.ts: T1, T2, U1, U2); percent half up to 2 decimals, "—" for a zero target (T10, T15).
 *  - SR self-service accounts see only their own rep, read-only (T7); list and CSV cover at most 24 months (U5);
 *    every CSV export is audited with filters and row count, without the exported data (U3).
 */

export const TARGET_ENTITY = "SalesTarget";

const repSelect = {
  id: true, code: true, type: true, status: true, supervisorId: true,
  employee: { select: { name: true } }, areaRef: { select: { name: true } }, supervisor: { select: { code: true } },
} satisfies Prisma.SalesRepresentativeSelect;

const version = (t: { createdAt: Date; updatedAt: Date | null }) => (t.updatedAt ?? t.createdAt).toISOString();

/** The months a request covers: one month, or `from`–`to` (default: the current month); at most 24 (U5). */
export function requestMonths(q: { month?: string; from?: string; to?: string }): { from: string; to: string; months: string[] } {
  const current = todayISO().slice(0, 7);
  const from = q.month ?? q.from ?? q.to ?? current;
  const to = q.month ?? q.to ?? q.from ?? current;
  if (to < from) throw new AppError("VALIDATION_ERROR", "The end month is before the start month", { fieldErrors: { to: ["Before the start month"] } });
  const months = monthsBetween(from, to);
  if (months.length > MAX_RANGE_MONTHS) {
    throw new AppError("VALIDATION_ERROR", `Choose at most ${MAX_RANGE_MONTHS} months`, { fieldErrors: { to: [`At most ${MAX_RANGE_MONTHS} months`] } });
  }
  return { from, to, months };
}

/** Posted facts of one rep between `from` and `to` (ISO dates), from the shared query layer, as achievement lines. */
async function repLines(db: Db, repId: string, from: string, to: string): Promise<AchievementLine[]> {
  const [alloc, rets, invs] = await Promise.all([postedAllocations(db, repId, to), postedReturns(db, repId, to), postedInvoices(db, repId, from, to)]);
  return achievementLines({
    invoices: invs.map((s) => ({ id: s.id, date: dbDateToISO(s.date), goods: s.goods, reversedOn: s.reversedOn ? dbDateToISO(s.reversedOn) : null })),
    allocations: alloc.map((a) => ({ paymentId: a.paymentId, saleId: a.saleId, amount: a.amount, date: dbDateToISO(a.date), reversedOn: a.reversedOn ? dbDateToISO(a.reversedOn) : null })),
    returns: rets.map((r) => ({ id: r.id, saleId: r.saleId, total: r.total, date: dbDateToISO(r.date) })),
  }, from, to);
}

/** The posted commission statement that froze this rep's month, if any (T4). */
async function frozenBy(db: Db, repId: string, month: string) {
  return db.commissionStatement.findFirst({ where: { repId, month: isoToDbDate(`${month}-01`), status: "POSTED" }, select: { statementNo: true } });
}

function frozenError(month: string, statementNo: string) {
  return rule(`Targets for ${monthLabel(month)} are frozen: commission statement ${statementNo} is posted.`, { code: "TARGET_FROZEN" });
}

export type TargetRow = {
  repId: string; repCode: string; repName: string; repType: string; repStatus: string; areaName: string | null; supervisorCode: string | null;
  month: string; targetId: string | null; version: string | null; note: string | null;
  salesTarget: string | null; salesAchieved: string; salesPercent: string | null; salesVariance: string | null;
  collectionTarget: string | null; collectionAchieved: string; collectionPercent: string | null; collectionVariance: string | null;
  frozen: boolean; statementNo: string | null;
};

export type TargetTotals = { salesTarget: string; salesAchieved: string; collectionTarget: string; collectionAchieved: string };

/**
 * Target achievement per SR/DSR and month — the one report function behind the page, the API and the CSV (also behind the
 * Reports menu and the dashboard, Steps 8 and 9). Active reps appear in every month; an inactive rep only in months
 * where it has a target or posted activity (T8: history stays visible).
 */
export async function targetAchievementReport(raw: unknown, scope: RepScope): Promise<{ from: string; to: string; months: string[]; rows: TargetRow[]; totals: TargetTotals }> {
  const q = parseInput(targetQuerySchema, raw ?? {});
  const { from, to, months } = requestMonths(q);
  const start = monthStartEnd(from).start;
  const end = monthStartEnd(to).end;
  const reps = await prisma.salesRepresentative.findMany({
    where: {
      AND: [scope ? { id: scope.repId } : {}, {
        ...(q.repId ? { id: q.repId } : {}),
        ...(q.repType ? { type: q.repType } : {}),
        ...(q.areaId ? { areaId: q.areaId } : {}),
        ...(q.supervisorId ? { supervisorId: q.supervisorId } : {}),
        ...(q.repStatus ? { status: q.repStatus } : {}),
      }],
    },
    select: repSelect,
    orderBy: [{ type: "asc" }, { code: "asc" }],
  });
  const repIds = reps.map((r) => r.id);
  const [targets, statements] = await Promise.all([
    prisma.salesTarget.findMany({ where: { repId: { in: repIds }, periodStart: { gte: isoToDbDate(start), lte: isoToDbDate(end) } } }),
    prisma.commissionStatement.findMany({ where: { repId: { in: repIds }, status: "POSTED", month: { gte: isoToDbDate(start), lte: isoToDbDate(end) } }, select: { repId: true, month: true, statementNo: true } }),
  ]);
  const targetOf = new Map(targets.map((t) => [`${t.repId}|${dbDateToISO(t.periodStart).slice(0, 7)}`, t]));
  const postedOf = new Map(statements.map((s) => [`${s.repId}|${dbDateToISO(s.month).slice(0, 7)}`, s.statementNo]));

  const rows: TargetRow[] = [];
  const tot = { st: new D(0), sa: new D(0), ct: new D(0), ca: new D(0) };
  for (const rep of reps) {
    const byMonth = achievementByMonth(await repLines(prisma, rep.id, start, end));
    for (const month of months) {
      const t = targetOf.get(`${rep.id}|${month}`) ?? null;
      const a = byMonth.get(month);
      if (rep.status !== "ACTIVE" && !t && !a) continue;
      const sales = a?.sales ?? new D(0);
      const coll = a?.collections ?? new D(0);
      const st = t ? t.salesTarget.toString() : null;
      const ct = t ? t.collectionTarget.toString() : null;
      const statementNo = postedOf.get(`${rep.id}|${month}`) ?? null;
      rows.push({
        repId: rep.id, repCode: rep.code, repName: rep.employee.name, repType: rep.type, repStatus: rep.status,
        areaName: rep.areaRef?.name ?? null, supervisorCode: rep.supervisor?.code ?? null,
        month, targetId: t?.id ?? null, version: t ? version(t) : null, note: t?.note ?? null,
        salesTarget: st ? moneyStr(st) : null, salesAchieved: moneyStr(sales), salesPercent: achievementPercent(sales, st), salesVariance: achievementVariance(sales, st),
        collectionTarget: ct ? moneyStr(ct) : null, collectionAchieved: moneyStr(coll), collectionPercent: achievementPercent(coll, ct), collectionVariance: achievementVariance(coll, ct),
        frozen: !!statementNo, statementNo,
      });
      if (st) tot.st = tot.st.plus(dec(st));
      if (ct) tot.ct = tot.ct.plus(dec(ct));
      tot.sa = tot.sa.plus(sales);
      tot.ca = tot.ca.plus(coll);
    }
  }
  rows.sort((x, y) => (x.month === y.month ? 0 : x.month < y.month ? 1 : -1));
  return { from, to, months, rows, totals: { salesTarget: moneyStr(tot.st), salesAchieved: moneyStr(tot.sa), collectionTarget: moneyStr(tot.ct), collectionAchieved: moneyStr(tot.ca) } };
}

/**
 * One month's target progress for the dashboard, from the report above (B8). Target and achievement cover the same
 * people: an SR / DSR without a target is counted in `withoutTarget`, and its achievement is left out of the percentage.
 */
export async function targetProgress(month: string, scope: RepScope): Promise<TargetProgress> {
  const { rows } = await targetAchievementReport({ month }, scope);
  const set = rows.filter((r) => r.targetId);
  const line = (achieved: (r: TargetRow) => string, target: (r: TargetRow) => string | null) => {
    const a = moneyStr(sum(set.map(achieved)));
    const t = moneyStr(sum(set.map((r) => target(r) ?? "0")));
    return { achieved: a, target: t, percent: achievementPercent(a, t) };
  };
  return {
    month, withTarget: set.length, withoutTarget: rows.length - set.length,
    sales: line((r) => r.salesAchieved, (r) => r.salesTarget), collections: line((r) => r.collectionAchieved, (r) => r.collectionTarget),
  };
}

/** One target (scoped: another rep's target is "not found"). */
export async function getTarget(id: string, scope: RepScope) {
  const t = await prisma.salesTarget.findUnique({
    where: { id },
    include: { rep: { select: repSelect }, createdBy: { select: { fullName: true } }, updatedBy: { select: { fullName: true } } },
  });
  if (!t || (scope && t.repId !== scope.repId)) throw notFound("Target");
  const month = dbDateToISO(t.periodStart).slice(0, 7);
  const posted = await frozenBy(prisma, t.repId, month);
  return {
    id: t.id, repId: t.repId, repCode: t.rep.code, repName: t.rep.employee.name, repType: t.rep.type, repStatus: t.rep.status, month,
    salesTarget: moneyStr(t.salesTarget.toString()), collectionTarget: moneyStr(t.collectionTarget.toString()), note: t.note,
    createdByName: t.createdBy?.fullName ?? null, createdAt: t.createdAt, updatedByName: t.updatedBy?.fullName ?? null, updatedAt: t.updatedAt,
    version: version(t), frozen: !!posted, statementNo: posted?.statementNo ?? null,
  };
}

/** T3, T5, T6, T8: a new target for an active rep in an unfrozen month (one per rep and month). */
export async function createTarget(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(targetCreateSchema, raw);
  const { start, end } = monthStartEnd(v.month);
  return withTx(async (tx) => {
    const reps = await tx.$queryRaw<{ id: string; status: string }[]>`SELECT "id", "status"::text AS status FROM "sales_representatives" WHERE "id" = ${v.repId} FOR SHARE`;
    if (!reps.length) throw new AppError("VALIDATION_ERROR", "SR / DSR not found", { fieldErrors: { repId: ["Not found"] } });
    if (reps[0].status !== "ACTIVE") throw rule("This SR / DSR is inactive. A new target is set only for an active SR / DSR.", { code: "TARGET_REP_INACTIVE" });
    const posted = await frozenBy(tx, v.repId, v.month);
    if (posted) throw frozenError(v.month, posted.statementNo);
    const existing = await tx.salesTarget.findUnique({ where: { repId_periodStart: { repId: v.repId, periodStart: isoToDbDate(start) } }, select: { id: true } });
    if (existing) throw new AppError("CONFLICT", `A target already exists for ${monthLabel(v.month)}. Edit it instead.`, { targetId: existing.id });
    const t = await tx.salesTarget.create({
      data: {
        repId: v.repId, periodStart: isoToDbDate(start), periodEnd: isoToDbDate(end),
        salesTarget: v.salesTarget, collectionTarget: v.collectionTarget, note: v.note, createdById: actor.user.id,
      },
    });
    await audit(tx, {
      userId: actor.user.id, action: "CREATE", entity: TARGET_ENTITY, entityId: t.id,
      after: { repId: v.repId, month: v.month, salesTarget: moneyStr(v.salesTarget), collectionTarget: moneyStr(v.collectionTarget), note: v.note }, ...meta,
    });
    return { id: t.id, version: version(t) };
  });
}

/** T4, T5, U4: change the amounts or note of an unfrozen target; refused when someone else changed it meanwhile. */
export async function updateTarget(actor: AuthContext, id: string, raw: unknown, meta: Meta) {
  const v = parseInput(targetUpdateSchema, raw);
  return withTx(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "sales_targets" WHERE "id" = ${id} FOR UPDATE`;
    if (!locked.length) throw notFound("Target");
    const t = await tx.salesTarget.findUniqueOrThrow({ where: { id } });
    const month = dbDateToISO(t.periodStart).slice(0, 7);
    if (version(t) !== v.expectedUpdatedAt) throw new AppError("CONFLICT", "This target was changed by someone else. Reload it and try again.");
    const posted = await frozenBy(tx, t.repId, month);
    if (posted) throw frozenError(month, posted.statementNo);
    const before = { salesTarget: moneyStr(t.salesTarget.toString()), collectionTarget: moneyStr(t.collectionTarget.toString()), note: t.note };
    const after = {
      salesTarget: v.salesTarget !== undefined ? moneyStr(v.salesTarget) : before.salesTarget,
      collectionTarget: v.collectionTarget !== undefined ? moneyStr(v.collectionTarget) : before.collectionTarget,
      note: v.note === undefined ? before.note : v.note,
    };
    const u = await tx.salesTarget.update({
      where: { id },
      data: { salesTarget: after.salesTarget, collectionTarget: after.collectionTarget, note: after.note, updatedById: actor.user.id },
    });
    await audit(tx, { userId: actor.user.id, action: "UPDATE", entity: TARGET_ENTITY, entityId: id, before, after: { repId: t.repId, month, ...after }, ...meta });
    return { id, version: version(u) };
  });
}

/** The documents behind a rep's achievement for one month (drill-down), from the same query layer. */
export async function achievementDetail(raw: unknown, scope: RepScope) {
  const v = parseInput(targetDetailSchema, raw);
  if (scope && v.repId !== scope.repId) throw notFound("SR / DSR");
  const rep = await prisma.salesRepresentative.findUnique({ where: { id: v.repId }, select: repSelect });
  if (!rep) throw notFound("SR / DSR");
  const { start, end } = monthStartEnd(v.month);
  const lines = await repLines(prisma, v.repId, start, end);
  const saleIds = [...new Set(lines.map((l) => l.saleId))];
  const paymentIds = [...new Set(lines.map((l) => l.paymentId).filter((x): x is string => !!x))];
  const returnIds = [...new Set(lines.map((l) => l.returnId).filter((x): x is string => !!x))];
  const [sales, payments, returns] = await Promise.all([
    prisma.sale.findMany({ where: { id: { in: saleIds } }, select: { id: true, invoiceNo: true, customer: { select: { name: true } } } }),
    prisma.salesPayment.findMany({ where: { id: { in: paymentIds } }, select: { id: true, receiptNo: true, fieldCollection: { select: { id: true } } } }),
    prisma.salesReturn.findMany({ where: { id: { in: returnIds } }, select: { id: true, returnNo: true } }),
  ]);
  const saleOf = new Map(sales.map((s) => [s.id, s]));
  const payOf = new Map(payments.map((p) => [p.id, p]));
  const retOf = new Map(returns.map((r) => [r.id, r]));
  const byMonth = achievementByMonth(lines).get(v.month);
  return {
    rep: { id: rep.id, code: rep.code, name: rep.employee.name, type: rep.type },
    month: v.month,
    salesAchieved: moneyStr(byMonth?.sales ?? 0), collectionAchieved: moneyStr(byMonth?.collections ?? 0),
    lines: lines.map((l) => ({
      ...l,
      invoiceNo: saleOf.get(l.saleId)?.invoiceNo ?? null, customerName: saleOf.get(l.saleId)?.customer.name ?? null,
      receiptNo: l.paymentId ? payOf.get(l.paymentId)?.receiptNo ?? null : null,
      fieldCollectionId: l.paymentId ? payOf.get(l.paymentId)?.fieldCollection?.id ?? null : null,
      returnNo: l.returnId ? retOf.get(l.returnId)?.returnNo ?? null : null,
    })),
  };
}

const pct = (p: string | null) => (p === null ? "—" : p);

/** CSV of the target achievement report (T12), scoped; audited with filters and row count only (U3). */
export async function exportTargetsCsv(actor: AuthContext, raw: unknown, scope: RepScope, meta: Meta) {
  const r = await targetAchievementReport(raw, scope);
  const rows: (string | null)[][] = [[
    "Month", "SR/DSR code", "SR/DSR name", "Type", "Status", "Area", "Supervisor",
    "Sales target", "Sales achieved", "Sales %", "Sales variance",
    "Collection target", "Collection achieved", "Collection %", "Collection variance", "Frozen", "Commission statement",
  ]];
  for (const x of r.rows) {
    rows.push([
      x.month, x.repCode, x.repName, x.repType, x.repStatus, x.areaName, x.supervisorCode,
      x.salesTarget, x.salesAchieved, pct(x.salesPercent), x.salesVariance,
      x.collectionTarget, x.collectionAchieved, pct(x.collectionPercent), x.collectionVariance, x.frozen ? "Yes" : "No", x.statementNo,
    ]);
  }
  const q = parseInput(targetQuerySchema, raw ?? {});
  const filters = { from: r.from, to: r.to, repId: scope?.repId ?? q.repId ?? null, repType: q.repType ?? null, areaId: q.areaId ?? null, supervisorId: q.supervisorId ?? null, repStatus: q.repStatus ?? null };
  await audit(prisma, { userId: actor.user.id, action: "EXPORT", entity: TARGET_ENTITY, entityId: "target-achievement", after: { format: "CSV", filters, rowCount: r.rows.length }, ...meta });
  return { fileName: `target-achievement-${r.from}-to-${r.to}.csv`, rows };
}

/** Who may do what on the targets screens (pages and API share it). */
export function targetRights(auth: AuthContext, scope: RepScope) {
  return { edit: !scope && can(auth, "sr", "EDIT"), export: can(auth, "sr", "EXPORT") };
}
