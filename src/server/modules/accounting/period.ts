import "server-only";
import { prisma, withTx, type Db, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import { postJournal, type JournalLineInput } from "../../posting/journal";
import { toAppError } from "../../http/handler";
import { decideApprovalIn, isSystemAdmin, requestApprovalIn } from "../approvals/service";
import { CHECKS } from "../../../../scripts/verify-ledgers";
import { closeRequestSchema, lockSchema, unlockRequestSchema } from "@/lib/validation/accounting";
import { D, dec, formatBDT, money, moneyStr, type Dec } from "@/lib/money";
import { addDaysISO, dbDateToISO, formatDate, isoToDbDate, todayISO } from "@/lib/dates";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Period lock, unlock and year-end close (M7; owner decisions D2, D13, D14, D15; C4, C6; owner's Step 9
 * safety requirements of 16-12-2026).
 *
 *  - Lock: one `lockedThrough` date per financial year, moved forward only, by `accounting:APPROVE`;
 *    inside the year and not after today; refused while a draft or a pending approval is dated on or
 *    before it.
 *  - Unlock: a system Admin / Super Admin asks (PERIOD_UNLOCK); a different system Admin / Super Admin
 *    approves; the earlier date is applied in the approval's transaction.
 *  - Close: a system Admin / Super Admin asks (YEAR_END_CLOSE) once every precondition holds; a
 *    different one approves; in one transaction the preconditions are checked again, the closing
 *    entry posts (income and expense into Retained Earnings, Drawings into Capital) and the year is
 *    closed for good.
 *
 * The database enforces the same rules (migrations 20261219000300 and 20261219000700). Every change and
 * every refusal is written to the audit log; a refusal is written after the failed transaction has
 * rolled back, so nothing else of it remains.
 */

const FY = "FinancialYear";

export interface Blocker { kind: string; ref: string; date: string | null; entity: string; entityId: string }

/** Drafts and pending approvals dated in the year up to `through` (the database's own list). */
export async function blockers(db: Db | Tx, fyId: string, through: string): Promise<Blocker[]> {
  const rows = await db.$queryRaw<{ kind: string; ref: string; doc_date: Date | null; entity: string; entity_id: string }[]>`
    SELECT * FROM dms_fy_blockers(${fyId}, ${isoToDbDate(through)}::date) ORDER BY doc_date NULLS LAST, kind, ref`;
  return rows.map((r) => ({ kind: r.kind, ref: r.ref, date: r.doc_date ? dbDateToISO(r.doc_date) : null, entity: r.entity, entityId: r.entity_id }));
}

async function lockYear(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "financial_years" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Financial year");
  return tx.financialYear.findUniqueOrThrow({ where: { id } });
}

/** Write the refusal to the audit log (its own transaction: the refused one has rolled back), then rethrow. */
async function refused<T>(actor: AuthContext, action: string, fyId: string, details: Record<string, unknown>, meta: Meta, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const e = toAppError(err);
    await audit(prisma, { userId: actor.user.id, action: `${action}_REFUSED`, entity: FY, entityId: fyId, after: { ...details, code: e.code, reason: e.message }, ...meta }).catch(() => undefined);
    throw err;
  }
}

function blockedError(list: Blocker[], what: string) {
  const first = list.slice(0, 5).map((b) => `${b.kind} ${b.ref}${b.date ? ` (${formatDate(b.date)})` : ""}`).join("; ");
  return new AppError("BUSINESS_RULE", `${what}: ${list.length} item(s) still open — ${first}${list.length > 5 ? "; …" : ""}. Post, delete or decide them first.`, { code: "LOCK_BLOCKED", blockers: list });
}

// ---------------------------------------------------------------------------------------------------
// Lock
// ---------------------------------------------------------------------------------------------------

export async function lockPeriod(actor: AuthContext, fyId: string, raw: unknown, meta: Meta) {
  const input = (raw ?? {}) as { lockedThrough?: unknown };
  return refused(actor, "PERIOD_LOCK", fyId, { lockedThrough: input.lockedThrough ?? null }, meta, async () => {
    if (!can(actor, "accounting", "APPROVE")) throw forbidden("Locking the books needs the accounting approve permission");
    const v = parseInput(lockSchema, raw);
    return withTx(async (tx) => {
      const fy = await lockYear(tx, fyId);
      if (fy.isClosed) throw rule(`${fy.name} is closed`);
      const start = dbDateToISO(fy.startDate), end = dbDateToISO(fy.endDate), today = todayISO();
      const current = fy.lockedThrough ? dbDateToISO(fy.lockedThrough) : null;
      if (v.lockedThrough < start || v.lockedThrough > end) throw new AppError("VALIDATION_ERROR", `The lock date must be inside ${fy.name} (${formatDate(start)} to ${formatDate(end)})`, { fieldErrors: { lockedThrough: ["Outside the financial year"] } });
      if (v.lockedThrough > today) throw new AppError("VALIDATION_ERROR", "The lock date cannot be after today", { fieldErrors: { lockedThrough: ["After today"] } });
      if (current && v.lockedThrough <= current) {
        throw rule(v.lockedThrough === current
          ? `${fy.name} is already locked through ${formatDate(current)}`
          : `The lock date only moves forward (now ${formatDate(current)}). An Admin can ask for an unlock.`);
      }
      const open = await blockers(tx, fy.id, v.lockedThrough);
      if (open.length) throw blockedError(open, `Cannot lock through ${formatDate(v.lockedThrough)}`);
      await tx.financialYear.update({ where: { id: fy.id }, data: { lockedThrough: isoToDbDate(v.lockedThrough), lockedById: actor.user.id, lockedAt: new Date() } });
      await audit(tx, { userId: actor.user.id, action: "PERIOD_LOCK", entity: FY, entityId: fy.id, before: { lockedThrough: current }, after: { financialYear: fy.name, lockedThrough: v.lockedThrough }, ...meta });
      return { id: fy.id, lockedThrough: v.lockedThrough };
    });
  });
}

// ---------------------------------------------------------------------------------------------------
// Unlock: request (Admin / Super Admin) and decision (another Admin / Super Admin)
// ---------------------------------------------------------------------------------------------------

async function pendingPeriodRequest(db: Db | Tx, fyId: string) {
  return db.approvalRequest.findFirst({ where: { entity: FY, entityId: fyId, status: "PENDING", type: { in: ["PERIOD_UNLOCK", "YEAR_END_CLOSE"] } } });
}

export async function requestUnlock(actor: AuthContext, fyId: string, raw: unknown, meta: Meta) {
  const input = (raw ?? {}) as { lockedThrough?: unknown; reason?: unknown };
  return refused(actor, "PERIOD_UNLOCK_REQUEST", fyId, { lockedThrough: input.lockedThrough ?? null, reason: input.reason ?? null }, meta, async () => {
    if (!isSystemAdmin(actor)) throw forbidden("Only an Admin or Super Admin can ask to unlock a period");
    const v = parseInput(unlockRequestSchema, raw);
    return withTx(async (tx) => {
      const fy = await lockYear(tx, fyId); // also serialises two requests for the same year
      if (fy.isClosed) throw rule(`${fy.name} is closed and can never be reopened`);
      if (!fy.lockedThrough) throw rule(`${fy.name} is not locked`);
      const current = dbDateToISO(fy.lockedThrough), start = dbDateToISO(fy.startDate);
      if (v.lockedThrough !== null && v.lockedThrough >= current) throw new AppError("VALIDATION_ERROR", `Choose a date before the current lock date (${formatDate(current)})`, { fieldErrors: { lockedThrough: ["Not before the current lock date"] } });
      if (v.lockedThrough !== null && v.lockedThrough < start) throw new AppError("VALIDATION_ERROR", `The date must be inside ${fy.name}; leave it empty to remove the lock`, { fieldErrors: { lockedThrough: ["Outside the financial year"] } });
      if (await pendingPeriodRequest(tx, fy.id)) throw rule(`An unlock or close request for ${fy.name} is already waiting for approval`);
      const to = v.lockedThrough ? `through ${formatDate(v.lockedThrough)}` : "(lock removed)";
      const req = await requestApprovalIn(tx, actor, {
        type: "PERIOD_UNLOCK", entity: FY, entityId: fy.id,
        reason: `Unlock ${fy.name}: locked through ${formatDate(current)} → ${to}. ${v.reason}`,
        payload: { lockedThrough: v.lockedThrough, from: current, financialYear: fy.name, reason: v.reason },
      }, meta);
      await audit(tx, { userId: actor.user.id, action: "PERIOD_UNLOCK_REQUEST", entity: FY, entityId: fy.id, after: { financialYear: fy.name, from: current, lockedThrough: v.lockedThrough, reason: v.reason, approvalRequestId: req.id }, ...meta });
      return { status: "PENDING_APPROVAL" as const, approvalId: req.id };
    });
  });
}

/** Approvals screen: an unlock is applied in the same transaction as its approval. */
export async function decideUnlock(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  const r = await prisma.approvalRequest.findUnique({ where: { id: approvalId } });
  if (!r) throw notFound("Approval request");
  return refused(actor, decision === "APPROVED" ? "PERIOD_UNLOCK" : "PERIOD_UNLOCK_REJECT", r.entityId, { approvalRequestId: approvalId, decision, note: note ?? null }, meta, () => withTx(async (tx) => {
    if (!isSystemAdmin(actor)) throw forbidden("Only an Admin or Super Admin can decide an unlock request");
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    const payload = (updated.payload ?? {}) as { lockedThrough?: string | null; reason?: string };
    if (decision === "REJECTED") {
      await audit(tx, { userId: actor.user.id, action: "PERIOD_UNLOCK_REJECTED", entity: FY, entityId: updated.entityId, after: { approvalRequestId: approvalId, requestedById: updated.requestedById, lockedThrough: payload.lockedThrough ?? null, note }, ...meta });
      return updated;
    }
    const fy = await lockYear(tx, updated.entityId);
    if (fy.isClosed) throw rule(`${fy.name} is closed and can never be reopened`);
    const current = fy.lockedThrough ? dbDateToISO(fy.lockedThrough) : null;
    const target = payload.lockedThrough ?? null;
    if (!current || (target !== null && target >= current)) throw rule(`${fy.name} is already ${current ? `locked only through ${formatDate(current)}` : "unlocked"}; reject this request instead`);
    await tx.financialYear.update({ where: { id: fy.id }, data: { lockedThrough: target ? isoToDbDate(target) : null, lastUnlockApprovalId: updated.id } });
    await audit(tx, {
      userId: actor.user.id, action: "PERIOD_UNLOCK", entity: FY, entityId: fy.id,
      before: { lockedThrough: current },
      after: { financialYear: fy.name, lockedThrough: target, requestedById: updated.requestedById, approvedById: actor.user.id, reason: payload.reason ?? updated.reason, approvalRequestId: updated.id },
      ...meta,
    });
    return updated;
  }));
}

// ---------------------------------------------------------------------------------------------------
// Year-end close
// ---------------------------------------------------------------------------------------------------

export interface CloseLine { accountId: string; code: string; name: string; debit: string; credit: string }

/** The closing entry (D15): income and expense of the year into Retained Earnings; Drawings into Capital. */
export async function closingLines(db: Db | Tx, fy: { startDate: Date; endDate: Date }) {
  const sums = await db.$queryRaw<{ id: string; code: string; name: string; type: string; system_key: string | null; net: string }[]>`
    SELECT c."id", c."code", c."name", c."type"::text AS type, c."systemKey" AS system_key, SUM(l."debit" - l."credit")::text AS net
      FROM "journal_entry_lines" l
      JOIN "journal_entries" e ON e."id" = l."journalEntryId"
      JOIN "chart_of_accounts" c ON c."id" = l."accountId"
     WHERE (c."type" IN ('INCOME', 'EXPENSE') AND e."date" BETWEEN ${fy.startDate} AND ${fy.endDate})
        OR (c."systemKey" = 'DRAWINGS' AND e."date" <= ${fy.endDate})
     GROUP BY c."id", c."code", c."name", c."type", c."systemKey"
     HAVING SUM(l."debit" - l."credit") <> 0
     ORDER BY c."code"`;
  const accounts = await db.chartOfAccount.findMany({ where: { systemKey: { in: ["RETAINED_EARNINGS", "CAPITAL"] } }, select: { id: true, code: true, name: true, systemKey: true } });
  const re = accounts.find((a) => a.systemKey === "RETAINED_EARNINGS")!;
  const capital = accounts.find((a) => a.systemKey === "CAPITAL")!;
  const lines: CloseLine[] = [];
  const add = (a: { id: string; code: string; name: string }, net: Dec) => {
    if (net.isZero()) return;
    lines.push({ accountId: a.id, code: a.code, name: a.name, debit: net.gt(0) ? moneyStr(net) : "0.00", credit: net.lt(0) ? moneyStr(net.neg()) : "0.00" });
  };
  let pl = new D(0); // Σ(debit − credit) of income and expense: negative = profit
  const drawingsRow = sums.find((s) => s.system_key === "DRAWINGS");
  for (const s of sums) {
    if (s === drawingsRow) continue;
    const net = dec(s.net);
    pl = pl.plus(net);
    add(s, net.neg()); // bring the account to zero
  }
  add(re, pl); // profit (pl < 0) is credited to Retained Earnings
  const drawings = drawingsRow ? dec(drawingsRow.net) : new D(0);
  if (drawingsRow) { add(drawingsRow, drawings.neg()); add(capital, drawings); } // D15: Drawings into Capital
  return { lines, netProfit: moneyStr(pl.neg()), drawings: moneyStr(drawings) };
}

export interface CloseCheck {
  key: string; label: string; ok: boolean; detail: string;
}

/** C6 and the owner's Step 9 preconditions; a non-zero 3900 is only a warning. */
export async function closeCheck(db: Db | Tx, fyId: string, opts: { ignoreApprovalId?: string } = {}) {
  const fy = await db.financialYear.findUnique({ where: { id: fyId } });
  if (!fy) throw notFound("Financial year");
  const start = dbDateToISO(fy.startDate), end = dbDateToISO(fy.endDate);
  const lockedThrough = fy.lockedThrough ? dbDateToISO(fy.lockedThrough) : null;
  const next = await db.financialYear.findFirst({ where: { startDate: isoToDbDate(addDaysISO(end, 1)) }, select: { id: true, name: true } });
  const earlierOpen = await db.financialYear.findMany({ where: { endDate: { lt: fy.startDate }, isClosed: false }, select: { name: true }, orderBy: { startDate: "asc" } });
  const open = (await blockers(db, fy.id, end)).filter((b) => !(b.entity === FY && b.ref === opts.ignoreApprovalId));
  const failedChecks: string[] = [];
  for (const c of CHECKS) {
    const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>(c.sql);
    // Name the failing check and the first record it found, so the problem can be traced.
    if (rows.length) failedChecks.push(`${c.name} — ${c.describe(rows[0])}${rows.length > 1 ? ` (and ${rows.length - 1} more; run npm run db:verify)` : ""}`);
  }
  const tb = await db.$queryRaw<{ dr: string; cr: string }[]>`
    SELECT COALESCE(SUM(l."debit"), 0)::text AS dr, COALESCE(SUM(l."credit"), 0)::text AS cr
      FROM "journal_entry_lines" l JOIN "journal_entries" e ON e."id" = l."journalEntryId" WHERE e."date" <= ${fy.endDate}`;
  const balanced = dec(tb[0].dr).eq(dec(tb[0].cr));
  const obe = await db.$queryRaw<{ bal: string }[]>`
    SELECT COALESCE(SUM(l."credit" - l."debit"), 0)::text AS bal
      FROM "journal_entry_lines" l JOIN "journal_entries" e ON e."id" = l."journalEntryId"
      JOIN "chart_of_accounts" c ON c."id" = l."accountId"
     WHERE c."systemKey" = 'OPENING_EQUITY' AND e."date" <= ${fy.endDate}`;
  const preview = await closingLines(db, fy);

  const checks: CloseCheck[] = [
    { key: "open", label: "The year is not closed yet", ok: !fy.isClosed, detail: fy.isClosed ? `${fy.name} is closed` : `${fy.name} is open` },
    { key: "locked", label: "The books are locked through the last day of the year", ok: lockedThrough === end, detail: lockedThrough ? `Locked through ${formatDate(lockedThrough)}; the year ends ${formatDate(end)}` : "Not locked" },
    { key: "next", label: "The next financial year exists", ok: !!next, detail: next ? next.name : `Create the year starting ${formatDate(addDaysISO(end, 1))}` },
    { key: "earlier", label: "Earlier financial years are closed", ok: earlierOpen.length === 0, detail: earlierOpen.length ? `Close ${earlierOpen.map((e) => e.name).join(", ")} first` : "None open" },
    { key: "pending", label: "No draft or pending approval in the year", ok: open.length === 0, detail: open.length ? open.slice(0, 5).map((b) => `${b.kind} ${b.ref}`).join("; ") + (open.length > 5 ? "; …" : "") : "None" },
    { key: "ledger", label: "Ledger integrity checks pass", ok: failedChecks.length === 0, detail: failedChecks.length ? failedChecks.join("; ") : `${CHECKS.length} checks passed` },
    { key: "trial", label: "The trial balance agrees", ok: balanced, detail: `Debit ${formatBDT(money(dec(tb[0].dr)))}, credit ${formatBDT(money(dec(tb[0].cr)))} at ${formatDate(end)}` },
  ];
  const warnings = dec(obe[0].bal).isZero() ? [] : [`Opening Balance Equity (3900) is ${formatBDT(money(dec(obe[0].bal)))} at the year end. It does not stop the close; move it to Capital from the opening balances review when it is verified.`];
  return {
    financialYear: { id: fy.id, name: fy.name, startDate: start, endDate: end, lockedThrough, isClosed: fy.isClosed, nextYear: next?.name ?? null },
    checks, ready: checks.every((c) => c.ok), warnings, blockers: open, preview,
  };
}

export async function requestClose(actor: AuthContext, fyId: string, raw: unknown, meta: Meta) {
  const input = (raw ?? {}) as { reason?: unknown };
  return refused(actor, "YEAR_END_CLOSE_REQUEST", fyId, { reason: input.reason ?? null }, meta, async () => {
    if (!isSystemAdmin(actor)) throw forbidden("Only an Admin or Super Admin can ask to close a financial year");
    const v = parseInput(closeRequestSchema, raw);
    return withTx(async (tx) => {
      const fy = await lockYear(tx, fyId);
      if (await pendingPeriodRequest(tx, fy.id)) throw rule(`An unlock or close request for ${fy.name} is already waiting for approval`);
      const c = await closeCheck(tx, fy.id);
      const failed = c.checks.filter((x) => !x.ok);
      if (failed.length) throw new AppError("BUSINESS_RULE", `${fy.name} cannot be closed yet: ${failed.map((f) => f.label.toLowerCase()).join("; ")}`, { code: "CLOSE_NOT_READY", checks: c.checks });
      const req = await requestApprovalIn(tx, actor, {
        type: "YEAR_END_CLOSE", entity: FY, entityId: fy.id,
        reason: `Close ${fy.name} (net ${dec(c.preview.netProfit).lt(0) ? "loss" : "profit"} ${formatBDT(c.preview.netProfit)}). ${v.reason}`,
        payload: { financialYear: fy.name, netProfit: c.preview.netProfit, drawings: c.preview.drawings, warnings: c.warnings, reason: v.reason },
      }, meta);
      await audit(tx, { userId: actor.user.id, action: "YEAR_END_CLOSE_REQUEST", entity: FY, entityId: fy.id, after: { financialYear: fy.name, reason: v.reason, netProfit: c.preview.netProfit, drawings: c.preview.drawings, warnings: c.warnings, approvalRequestId: req.id }, ...meta });
      return { status: "PENDING_APPROVAL" as const, approvalId: req.id, warnings: c.warnings };
    });
  });
}

/** Approvals screen: on approval the preconditions are checked again, the closing entry posts and the year closes — all or nothing. */
export async function decideClose(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  const r = await prisma.approvalRequest.findUnique({ where: { id: approvalId } });
  if (!r) throw notFound("Approval request");
  return refused(actor, decision === "APPROVED" ? "YEAR_END_CLOSE" : "YEAR_END_CLOSE_REJECT", r.entityId, { approvalRequestId: approvalId, decision, note: note ?? null }, meta, () => withTx(async (tx) => {
    if (!isSystemAdmin(actor)) throw forbidden("Only an Admin or Super Admin can decide a close request");
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    if (decision === "REJECTED") {
      await audit(tx, { userId: actor.user.id, action: "YEAR_END_CLOSE_REJECTED", entity: FY, entityId: updated.entityId, after: { approvalRequestId: approvalId, requestedById: updated.requestedById, note }, ...meta });
      return updated;
    }
    const fy = await lockYear(tx, updated.entityId);
    const c = await closeCheck(tx, fy.id, { ignoreApprovalId: updated.id });
    const failed = c.checks.filter((x) => !x.ok);
    if (failed.length) throw new AppError("BUSINESS_RULE", `${fy.name} cannot be closed: ${failed.map((f) => f.label.toLowerCase()).join("; ")}`, { code: "CLOSE_NOT_READY", checks: c.checks });

    const end = dbDateToISO(fy.endDate);
    let entryNo: string | null = null;
    if (c.preview.lines.length) {
      const lines: JournalLineInput[] = c.preview.lines.map((l) => ({ account: { id: l.accountId }, debit: l.debit, credit: l.credit, memo: "Year-end close" }));
      const je = await postJournal(tx, { date: end, source: "YEAR_END_CLOSE", sourceId: fy.id, narration: `Year-end close of ${fy.name}`, userId: actor.user.id, approvalRequestId: updated.id, lines });
      entryNo = je.entryNo;
    }
    await tx.financialYear.update({ where: { id: fy.id }, data: { isClosed: true, closeApprovalId: updated.id, closedAt: new Date(), closedById: actor.user.id } });
    if (fy.isCurrent) {
      const next = await tx.financialYear.findFirst({ where: { startDate: isoToDbDate(addDaysISO(end, 1)) } });
      if (next) {
        await tx.financialYear.update({ where: { id: fy.id }, data: { isCurrent: false } });
        await tx.financialYear.update({ where: { id: next.id }, data: { isCurrent: true } });
      }
    }
    await audit(tx, {
      userId: actor.user.id, action: "YEAR_END_CLOSE", entity: FY, entityId: fy.id,
      after: { financialYear: fy.name, closingEntryNo: entryNo, netProfit: c.preview.netProfit, drawingsToCapital: c.preview.drawings, warnings: c.warnings, requestedById: updated.requestedById, approvedById: actor.user.id, approvalRequestId: updated.id },
      ...meta,
    });
    return updated;
  }, { timeout: 60000 }));
}

/** Settings → Financial years: what each year shows about its lock and close. */
export async function periodOverview() {
  const years = await prisma.financialYear.findMany({ orderBy: { startDate: "desc" } });
  const pending = await prisma.approvalRequest.findMany({
    where: { entity: FY, status: "PENDING", type: { in: ["PERIOD_UNLOCK", "YEAR_END_CLOSE"] } },
    include: { requestedBy: { select: { fullName: true } } },
  });
  const users = await prisma.user.findMany({ where: { id: { in: years.flatMap((y) => [y.lockedById, y.closedById]).filter((x): x is string => !!x) } }, select: { id: true, fullName: true } });
  const name = new Map(users.map((u) => [u.id, u.fullName]));
  return years.map((y) => {
    const p = pending.find((x) => x.entityId === y.id);
    return {
      id: y.id, name: y.name, startDate: dbDateToISO(y.startDate), endDate: dbDateToISO(y.endDate), isCurrent: y.isCurrent, isClosed: y.isClosed,
      lockedThrough: y.lockedThrough ? dbDateToISO(y.lockedThrough) : null, lockedBy: y.lockedById ? name.get(y.lockedById) ?? null : null, lockedAt: y.lockedAt,
      closedAt: y.closedAt, closedBy: y.closedById ? name.get(y.closedById) ?? null : null,
      pending: p ? { id: p.id, type: p.type, by: p.requestedBy.fullName, reason: p.reason } : null,
    };
  });
}
