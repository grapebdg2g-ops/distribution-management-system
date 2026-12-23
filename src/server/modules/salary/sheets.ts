import "server-only";
import { prisma, Prisma, type Db, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { nextDocNumber } from "../../posting/numbering";
import { postJournal } from "../../posting/journal";
import { decideApprovalIn, listApprovals, paymentReversalBlockers, requestApprovalIn } from "../approvals/service";
import { lineSettlement, paidByLine } from "./payments";
import { approvalThreshold } from "../accounting/reversals";
import { generateSheetSchema, lineEditSchema, recalculateSchema } from "@/lib/validation/salary";
import { approvableFrom, eligibleForMonth, lineTotals, monthLabel, needsDateCheck, salaryMonthBounds, salaryMonthClosed } from "@/lib/salary-calc";
import { D, dec, moneyStr } from "@/lib/money";
import { dbDateToISO, isoToDMY, isoToDbDate, todayISO } from "@/lib/dates";
import type { SalaryComponentType, SalarySheetStatus } from "@/generated/prisma/enums";
import {
  auditSalaryRefusal, conflict, employeeOfUser, recordMaker, salaryTx, SALARY_PAYMENT_ENTITY, SALARY_SHEET_ENTITY, SALARY_SHEET_REVERSAL_ENTITY, type Meta,
} from "./shared";
import { userNames } from "./structures";

/**
 * Phase 5 Step 6c — monthly salary sheets (docs/PHASE5_STEP6C_PLAN.md §5, §6; parent plan §4.3, §5.2, §6.3–§6.5).
 *
 *  - Generate (S3, S5): one sheet per month, during or after the month; one line per employee who is eligible by the
 *    join / exit dates and has a structure in force, with the gross and the recurring components copied (a snapshot).
 *    Eligible employees without a structure are listed as "Not included — no salary structure" (S5); active employees
 *    excluded only by a missing join date or an old exit date as "Not included — check join / exit date" (OD-6).
 *  - Edit (S2, S8): one-time components only; a correction of an earlier posted month names that sheet. Net ≥ 0.
 *  - Recalculate: refreshes gross, recurring components and the employees included; keeps one-time components.
 *  - Submit (S3): before or after the month ends; no stale line, no missing eligible employee (OD-3), a line with pay
 *    (OD-4). Opens the sheet's private SALARY_SHEET request (§7).
 *  - Approve = post (P4, P7, S7, S10b): one transaction — the decision, the journal Dr 6100 / Cr 2410 per employee
 *    dated the month's last day, and POSTED. Any failure leaves the sheet SUBMITTED and the request pending.
 *  - Reject: back to DRAFT; the rejected request stays for the history.
 *  - Makers (S7, OD-2): the creator, every draft editor, every submitter and every recalculator — none may approve.
 * The database enforces the same (migrations 20261220000900 and 20261220001100).
 */

const EMPLOYEE_SELECT = { id: true, code: true, name: true, designation: true, department: true, status: true, joinDate: true, exitDate: true } as const;

type Recurring = { name: string; type: SalaryComponentType; amount: string; note: string | null };
type Desired = { employeeId: string; code: string; name: string; structureId: string; gross: string; recurring: Recurring[] };
type Listed = { employeeId: string; code: string; name: string };

const iso = (d: Date) => dbDateToISO(d);
const key = (c: { name: string; type: string; amount: { toString(): string } | string }) => `${c.type}|${c.name}|${moneyStr(c.amount.toString())}`;
const sameMultiset = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

/** Who is included in a month, with the structure in force (S4, S5), and the two "Not included" lists (S5, OD-6). */
async function computeMonth(db: Db, monthStart: string, periodEnd: string) {
  const employees = await db.employee.findMany({ select: EMPLOYEE_SELECT, orderBy: { code: "asc" } });
  const structures = await db.employeeSalaryStructure.findMany({
    where: { effectiveFrom: { lte: isoToDbDate(monthStart) } },
    include: { components: true },
    orderBy: [{ effectiveFrom: "desc" }],
  });
  const inForce = new Map<string, (typeof structures)[number]>();
  for (const s of structures) if (!inForce.has(s.employeeId)) inForce.set(s.employeeId, s);
  const included = new Map<string, Desired>();
  const noStructure: Listed[] = [];
  const checkDates: Listed[] = [];
  for (const e of employees) {
    const dates = { joinDate: e.joinDate ? iso(e.joinDate) : null, exitDate: e.exitDate ? iso(e.exitDate) : null, status: e.status };
    if (!eligibleForMonth(dates, monthStart, periodEnd)) {
      if (needsDateCheck(dates, monthStart, periodEnd)) checkDates.push({ employeeId: e.id, code: e.code, name: e.name });
      continue;
    }
    const s = inForce.get(e.id);
    if (!s) {
      noStructure.push({ employeeId: e.id, code: e.code, name: e.name });
      continue;
    }
    included.set(e.id, {
      employeeId: e.id, code: e.code, name: e.name, structureId: s.id, gross: s.gross.toString(),
      recurring: s.components.map((c) => ({ name: c.name, type: c.type, amount: c.amount.toString(), note: c.note })),
    });
  }
  return { included, noStructure, checkDates };
}

type ExistingLine = Prisma.SalarySheetLineGetPayload<{ include: { components: true; employee: { select: { code: true; name: true } } } }>;

/** The difference between a draft's lines and what its month needs now. */
function diffLines(existing: ExistingLine[], included: Map<string, Desired>) {
  const added: Desired[] = [];
  const removed: ExistingLine[] = [];
  const changed: { line: ExistingLine; to: Desired }[] = [];
  const seen = new Set<string>();
  for (const l of existing) {
    seen.add(l.employeeId);
    const d = included.get(l.employeeId);
    if (!d) {
      removed.push(l);
      continue;
    }
    const rec = l.components.filter((c) => c.recurring).map(key);
    if (d.structureId !== l.structureId || !dec(d.gross).equals(dec(l.gross.toString())) || !sameMultiset(rec, d.recurring.map(key))) changed.push({ line: l, to: d });
  }
  for (const d of included.values()) if (!seen.has(d.employeeId)) added.push(d);
  return { added, removed, changed };
}

async function lockSheet(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "salary_sheets" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw notFound("Salary sheet");
  return tx.salarySheet.findUniqueOrThrow({ where: { id } });
}

async function sheetLines(db: Db, sheetId: string) {
  return db.salarySheetLine.findMany({
    where: { sheetId }, include: { components: { orderBy: [{ recurring: "desc" }, { type: "asc" }, { name: "asc" }] }, employee: { select: { code: true, name: true } } },
    orderBy: { employee: { code: "asc" } },
  });
}

/** Create a line with the snapshot of its structure (and any one-time components kept from before). */
async function createLine(tx: Tx, sheetId: string, d: Desired, oneTime: { name: string; type: SalaryComponentType; amount: string; note: string | null; adjustsSheetId: string | null }[] = [], note: string | null = null) {
  const t = lineTotals(d.gross, [...d.recurring, ...oneTime]);
  if (t.negative) throw rule(`Deductions cannot exceed gross pay plus allowances (${d.code})`, { code: "NEGATIVE_NET" });
  const line = await tx.salarySheetLine.create({
    data: { sheetId, employeeId: d.employeeId, structureId: d.structureId, gross: d.gross, allowances: t.allowances, deductions: t.deductions, net: t.net, note },
  });
  for (const c of d.recurring) await tx.salarySheetLineComponent.create({ data: { lineId: line.id, name: c.name, type: c.type, amount: c.amount, note: c.note, recurring: true } });
  for (const c of oneTime) await tx.salarySheetLineComponent.create({ data: { lineId: line.id, name: c.name, type: c.type, amount: c.amount, note: c.note, recurring: false, adjustsSheetId: c.adjustsSheetId } });
  return line;
}

/** Generate a month's draft (salary:CREATE; S3, S5). */
export async function generateSheet(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(generateSheetSchema, raw);
  const { monthStart, periodEnd } = salaryMonthBounds(v.month);
  if (monthStart > `${todayISO().slice(0, 7)}-01`) throw rule("A salary sheet is generated during or after its month (S3)", { code: "FUTURE_MONTH" });
  return salaryTx(actor, async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"salary_month:" + monthStart}))`;
    const existing = await tx.salarySheet.findFirst({ where: { month: isoToDbDate(monthStart), status: { not: "REVERSED" } }, select: { sheetNo: true } });
    if (existing) throw conflict(`${existing.sheetNo} already covers ${monthLabel(monthStart)}; recalculate it instead`);
    const c = await computeMonth(tx, monthStart, periodEnd);
    if (!c.included.size) throw rule(`No employee can be included in ${monthLabel(monthStart)}: none has a salary structure in force and matching join / exit dates`, { code: "NOBODY_INCLUDED" });
    const sheetNo = await nextDocNumber(tx, "SALARY_SHEET", periodEnd, { allowLocked: true });
    const sheet = await tx.salarySheet.create({
      data: { sheetNo, month: isoToDbDate(monthStart), periodEnd: isoToDbDate(periodEnd), createdById: actor.user.id, calculatedById: actor.user.id },
    }).catch((e: unknown) => {
      if ((e as { code?: string }).code === "P2002") throw conflict(`A salary sheet for ${monthLabel(monthStart)} already exists`);
      throw e;
    });
    for (const d of c.included.values()) await createLine(tx, sheet.id, d);
    await audit(tx, {
      userId: actor.user.id, action: "GENERATE", entity: SALARY_SHEET_ENTITY, entityId: sheet.id,
      after: { sheetNo, month: v.month, employees: c.included.size, notIncludedNoStructure: c.noStructure.length, notIncludedCheckDates: c.checkDates.length },
      ...meta,
    });
    return { id: sheet.id, sheetNo, employees: c.included.size };
  });
}

/** Replace a draft line's one-time components (S2, S8); recurring ones come only from the structure. */
export async function editLine(actor: AuthContext, sheetId: string, lineId: string, raw: unknown, meta: Meta) {
  const v = parseInput(lineEditSchema, raw);
  return salaryTx(actor, async (tx) => {
    const s = await lockSheet(tx, sheetId);
    if (s.status !== "DRAFT") throw rule(`${s.sheetNo} is ${s.status.toLowerCase()}; only a draft is edited`, { code: "SHEET_NOT_DRAFT" });
    if (v.expectedCalculatedAt && v.expectedCalculatedAt !== s.calculatedAt.toISOString()) throw conflict(`${s.sheetNo} was recalculated since you opened it; reload it`);
    const line = await tx.salarySheetLine.findFirst({ where: { id: lineId, sheetId }, include: { components: true, employee: { select: { code: true } } } });
    if (!line) throw notFound("Salary sheet line");
    for (const [i, c] of v.components.entries()) {
      if (!c.adjustsSheetId) continue;
      const adj = await tx.salarySheet.findUnique({ where: { id: c.adjustsSheetId }, select: { status: true, month: true } });
      if (!adj || adj.status !== "POSTED" || adj.month >= s.month) {
        throw new AppError("VALIDATION_ERROR", "An adjustment corrects an earlier posted salary sheet", { fieldErrors: { [`components.${i}.adjustsSheetId`]: ["Choose an earlier posted sheet"] } });
      }
    }
    const recurring = line.components.filter((c) => c.recurring);
    const t = lineTotals(line.gross.toString(), [...recurring.map((c) => ({ type: c.type, amount: c.amount.toString() })), ...v.components]);
    if (t.negative) throw new AppError("VALIDATION_ERROR", "Deductions cannot exceed gross pay plus allowances", { fieldErrors: { components: ["The net salary would be negative"] } });
    const before = {
      employee: line.employee.code, note: line.note,
      oneTime: line.components.filter((c) => !c.recurring).map((c) => ({ name: c.name, type: c.type, amount: c.amount.toString(), note: c.note, adjustsSheetId: c.adjustsSheetId })),
      allowances: line.allowances.toString(), deductions: line.deductions.toString(), net: line.net.toString(),
    };
    await tx.salarySheetLineComponent.deleteMany({ where: { lineId, recurring: false } });
    for (const c of v.components) {
      await tx.salarySheetLineComponent.create({ data: { lineId, name: c.name, type: c.type, amount: c.amount, note: c.note, recurring: false, adjustsSheetId: c.adjustsSheetId } });
    }
    await tx.salarySheetLine.update({ where: { id: lineId }, data: { allowances: t.allowances, deductions: t.deductions, net: t.net, note: v.note } });
    await audit(tx, {
      userId: actor.user.id, action: "UPDATE", entity: SALARY_SHEET_ENTITY, entityId: sheetId,
      before, after: { employee: line.employee.code, note: v.note, oneTime: v.components, allowances: t.allowances, deductions: t.deductions, net: t.net, lineId },
      ...meta,
    });
    return { id: lineId, allowances: t.allowances, deductions: t.deductions, net: t.net };
  });
}

function describeDiff(d: ReturnType<typeof diffLines>) {
  return {
    added: d.added.map((x) => ({ code: x.code, name: x.name })),
    removed: d.removed.map((l) => ({ code: l.employee.code, name: l.employee.name, oneTimeComponents: l.components.filter((c) => !c.recurring).length })),
    changed: d.changed.map((c) => ({ code: c.line.employee.code, name: c.line.employee.name })),
  };
}

/** Preview (confirm = false) or apply (confirm = true) a recalculation of a draft. */
export async function recalculateSheet(actor: AuthContext, sheetId: string, raw: unknown, meta: Meta) {
  const v = parseInput(recalculateSchema, raw);
  return salaryTx(actor, async (tx) => {
    const s = await lockSheet(tx, sheetId);
    if (s.status !== "DRAFT") throw rule(`${s.sheetNo} is ${s.status.toLowerCase()}; only a draft is recalculated`, { code: "SHEET_NOT_DRAFT" });
    const monthStart = iso(s.month);
    const c = await computeMonth(tx, monthStart, iso(s.periodEnd));
    const lines = await sheetLines(tx, sheetId);
    const diff = diffLines(lines, c.included);
    const summary = describeDiff(diff);
    // A kept line whose new gross no longer covers its one-time deductions cannot be recalculated as it is.
    const negative = diff.changed.filter(({ line, to }) => lineTotals(to.gross, [...to.recurring, ...line.components.filter((x) => !x.recurring).map((x) => ({ type: x.type, amount: x.amount.toString() }))]).negative)
      .map(({ line }) => line.employee.code);
    if (!v.confirm) return { applied: false, ...summary, negative };
    if (negative.length) throw rule(`The net salary would be negative for ${negative.join(", ")}; change their one-time components first`, { code: "NEGATIVE_NET" });
    if (diff.added.length + diff.removed.length + diff.changed.length === 0) {
      // Nothing changed: the recalculation is still an action on the draft by this user (OD-2).
      await tx.salarySheet.update({ where: { id: sheetId }, data: { calculatedById: actor.user.id, calculatedAt: new Date() } });
      await recordMaker(tx, sheetId);
    } else {
      for (const l of diff.removed) {
        await tx.salarySheetLineComponent.deleteMany({ where: { lineId: l.id } });
        await tx.salarySheetLine.delete({ where: { id: l.id } });
      }
      for (const { line, to } of diff.changed) {
        const oneTime = line.components.filter((x) => !x.recurring);
        const t = lineTotals(to.gross, [...to.recurring, ...oneTime.map((x) => ({ type: x.type, amount: x.amount.toString() }))]);
        await tx.salarySheetLineComponent.deleteMany({ where: { lineId: line.id, recurring: true } });
        for (const r of to.recurring) await tx.salarySheetLineComponent.create({ data: { lineId: line.id, name: r.name, type: r.type, amount: r.amount, note: r.note, recurring: true } });
        await tx.salarySheetLine.update({ where: { id: line.id }, data: { structureId: to.structureId, gross: to.gross, allowances: t.allowances, deductions: t.deductions, net: t.net } });
      }
      for (const d of diff.added) await createLine(tx, sheetId, d);
      await tx.salarySheet.update({ where: { id: sheetId }, data: { calculatedById: actor.user.id, calculatedAt: new Date() } });
      await recordMaker(tx, sheetId);
    }
    await audit(tx, {
      userId: actor.user.id, action: "RECALCULATE", entity: SALARY_SHEET_ENTITY, entityId: sheetId,
      after: { sheetNo: s.sheetNo, added: summary.added.map((x) => x.code), removed: summary.removed.map((x) => x.code), changed: summary.changed.map((x) => x.code) },
      ...meta,
    });
    return { applied: true, ...summary, negative };
  });
}

/** Submit a draft for the independent approval (salary:CREATE; S3, S7, OD-2, OD-3, OD-4). */
export async function submitSheet(actor: AuthContext, sheetId: string, meta: Meta) {
  return salaryTx(actor, async (tx) => {
    const s = await lockSheet(tx, sheetId);
    if (s.status !== "DRAFT") throw rule(`${s.sheetNo} is already ${s.status.toLowerCase()}`, { code: "SHEET_NOT_DRAFT" });
    const c = await computeMonth(tx, iso(s.month), iso(s.periodEnd));
    const lines = await sheetLines(tx, sheetId);
    const diff = diffLines(lines, c.included);
    if (diff.changed.length || diff.removed.length) {
      throw rule(`The salary structures or employee dates changed since ${s.sheetNo} was calculated; recalculate it first`, { code: "SHEET_STALE", ...describeDiff(diff) });
    }
    if (diff.added.length) {
      throw rule(`${diff.added.map((d) => d.code).join(", ")} ${diff.added.length === 1 ? "is" : "are"} eligible with a salary structure but not on ${s.sheetNo}; recalculate it first (OD-3)`, { code: "SHEET_INCOMPLETE" });
    }
    if (!lines.some((l) => dec(l.net.toString()).gt(0))) throw rule(`${s.sheetNo} has no employee with pay; an all-zero sheet is not submitted (OD-4)`, { code: "SHEET_ALL_ZERO" });
    await recordMaker(tx, sheetId); // OD-2: every submitter stays a maker after a rejection
    const label = monthLabel(iso(s.month));
    const req = await requestApprovalIn(tx, actor, {
      type: "SALARY_SHEET", entity: SALARY_SHEET_ENTITY, entityId: sheetId,
      reason: `Salary sheet ${s.sheetNo} — ${label}`,
      payload: { sheetNo: s.sheetNo, month: iso(s.month).slice(0, 7), employees: lines.length },
    }, meta);
    await tx.salarySheet.update({ where: { id: sheetId }, data: { status: "SUBMITTED", submittedById: actor.user.id, approvalId: req.id } });
    await audit(tx, { userId: actor.user.id, action: "SUBMIT", entity: SALARY_SHEET_ENTITY, entityId: sheetId, after: { sheetNo: s.sheetNo, approvalId: req.id, employees: lines.length }, ...meta });
    return { id: sheetId, status: "SUBMITTED" as const, approvalId: req.id };
  });
}

/** The makers of a sheet (S7, OD-2): creator, last calculator, current submitter and every recorded editor. */
async function makersOf(db: Db, s: { id: string; createdById: string; calculatedById: string; submittedById: string | null }) {
  const editors = await db.salarySheetEditor.findMany({ where: { sheetId: s.id }, select: { userId: true } });
  return new Set([s.createdById, s.calculatedById, s.submittedById, ...editors.map((e) => e.userId)].filter((x): x is string => !!x));
}

/** Why this user may not approve this sheet now (empty = may approve); also used to hide the Approve button. */
export async function approvalBlockers(db: Db, actorId: string, s: { id: string; sheetNo: string; createdById: string; calculatedById: string; submittedById: string | null; periodEnd: Date; month: Date }, today = todayISO()) {
  const out: { code: string; message: string }[] = [];
  if ((await makersOf(db, s)).has(actorId)) out.push({ code: "MAKER", message: "You created, edited or submitted this sheet, so another user must approve it (S7)" });
  const emp = await employeeOfUser(db, actorId);
  if (emp && (await db.salarySheetLine.count({ where: { sheetId: s.id, employeeId: emp } }))) {
    out.push({ code: "OWN_LINE", message: "This sheet contains your own salary, so another user must approve it (S10b)" });
  }
  const periodEnd = iso(s.periodEnd);
  if (!salaryMonthClosed(periodEnd, today)) {
    out.push({ code: "MONTH_OPEN", message: `Salary for ${monthLabel(iso(s.month))} can be approved from ${isoToDMY(approvableFrom(periodEnd))}.` });
  }
  // OD-3 and the stale rule again at approval: a structure or employee date that changed after submission (for an
  // employee not on the sheet, whose structures 6a does not lock) means the sheet must go back to draft.
  const c = await computeMonth(db, iso(s.month), periodEnd);
  const diff = diffLines(await sheetLines(db, s.id), c.included);
  if (diff.changed.length || diff.removed.length) {
    out.push({ code: "SHEET_STALE", message: `The salary structures or employee dates changed since ${s.sheetNo} was submitted; reject it so it can be recalculated` });
  } else if (diff.added.length) {
    out.push({ code: "SHEET_INCOMPLETE", message: `${diff.added.map((d) => d.code).join(", ")} ${diff.added.length === 1 ? "is" : "are"} eligible with a salary structure but not on ${s.sheetNo}; reject it so it can be recalculated (OD-3)` });
  }
  return out;
}

/**
 * The Approvals decision for a salary sheet (P4): approve = post in the decision's transaction, or reject = back to
 * draft. A refused approval leaves nothing and is then audited (APPROVE_REFUSED) in its own transaction.
 */
export async function decideSalarySheet(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  const req = await prisma.approvalRequest.findUnique({ where: { id: approvalId }, select: { entityId: true } });
  if (!req) throw notFound("Approval request");
  const run = () => salaryTx(actor, async (tx) => {
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    if (updated.entity !== SALARY_SHEET_ENTITY || updated.type !== "SALARY_SHEET") throw new AppError("INTERNAL", "Not a salary sheet request");
    const s = await lockSheet(tx, updated.entityId);
    if (s.status !== "SUBMITTED" || s.approvalId !== updated.id) throw rule(`${s.sheetNo} is not waiting for this approval`, { code: "NOT_WAITING" });
    if (decision === "REJECTED") {
      await tx.salarySheet.update({ where: { id: s.id }, data: { status: "DRAFT", submittedById: null, approvalId: null } });
      await audit(tx, { userId: actor.user.id, action: "REJECT", entity: SALARY_SHEET_ENTITY, entityId: s.id, after: { sheetNo: s.sheetNo, approvalId: updated.id, note }, ...meta });
      return updated;
    }
    const blockers = await approvalBlockers(tx, actor.user.id, s);
    if (blockers.length) {
      const b = blockers[0];
      if (b.code === "MONTH_OPEN") throw rule(b.message, { code: "SALARY_MONTH_OPEN" });
      if (b.code === "SHEET_STALE" || b.code === "SHEET_INCOMPLETE") throw rule(b.message, { code: b.code });
      throw forbidden(b.message);
    }
    const lines = await tx.salarySheetLine.findMany({ where: { sheetId: s.id }, select: { employeeId: true, net: true } });
    const paid = lines.filter((l) => dec(l.net.toString()).gt(0));
    if (!paid.length) throw rule(`${s.sheetNo} has no employee with pay`, { code: "SHEET_ALL_ZERO" });
    const label = monthLabel(iso(s.month));
    const je = await postJournal(tx, {
      date: iso(s.periodEnd), source: "SALARY", sourceId: s.id, userId: actor.user.id, approvalRequestId: updated.id,
      narration: `Salary sheet ${s.sheetNo} — ${label}`,
      lines: paid.flatMap((l) => [
        { account: { key: "SALARIES_EXPENSE" as const }, debit: l.net.toString(), employeeId: l.employeeId },
        { account: { key: "PAYROLL_PAYABLE" as const }, credit: l.net.toString(), employeeId: l.employeeId },
      ]),
    });
    await tx.salarySheet.update({ where: { id: s.id }, data: { status: "POSTED", approvedById: actor.user.id, journalEntryId: je.id } });
    await audit(tx, {
      userId: actor.user.id, action: "POST", entity: SALARY_SHEET_ENTITY, entityId: s.id,
      after: { sheetNo: s.sheetNo, entryNo: je.entryNo, approvalId: updated.id, employees: lines.length, submittedById: s.submittedById },
      ...meta,
    });
    return updated;
  });
  if (decision !== "APPROVED") return run();
  return auditSalaryRefusal(actor, { action: "APPROVE_REFUSED", entity: SALARY_SHEET_ENTITY, entityId: req.entityId, details: { approvalId } }, meta, run);
}

// ───────────────────────────── Reads (salary:VIEW) ─────────────────────────────

export type SheetListQuery = ListQuery & { status?: string; month?: string };

export async function listSheets(q: SheetListQuery) {
  const status = ["DRAFT", "SUBMITTED", "POSTED", "REVERSED"].includes(q.status ?? "") ? (q.status as SalarySheetStatus) : undefined;
  const where: Prisma.SalarySheetWhereInput = {
    ...(status ? { status } : {}),
    ...(q.month && /^\d{4}-\d{2}$/.test(q.month) ? { month: isoToDbDate(`${q.month}-01`) } : {}),
    ...(q.search ? { sheetNo: { contains: q.search, mode: "insensitive" as const } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.salarySheet.findMany({ where, orderBy: [{ month: "desc" }, { sheetNo: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.salarySheet.count({ where }),
  ]);
  const sums = rows.length
    ? await prisma.salarySheetLine.groupBy({ by: ["sheetId"], where: { sheetId: { in: rows.map((r) => r.id) } }, _sum: { net: true }, _count: true })
    : [];
  const by = new Map(sums.map((x) => [x.sheetId, x]));
  // Step 6d: paid (payments less reversed payments) per sheet, never stored; unpaid = total net − paid.
  const paidRows = rows.length
    ? await prisma.$queryRaw<{ sheetId: string; paid: string }[]>`
        SELECT l."sheetId", (COALESCE(SUM(p."amount"), 0) - COALESCE(SUM(p."amount") FILTER (WHERE r."id" IS NOT NULL), 0))::text AS paid
          FROM "salary_payments" p JOIN "salary_sheet_lines" l ON l."id" = p."sheetLineId"
          LEFT JOIN "salary_payment_reversals" r ON r."paymentId" = p."id"
         WHERE l."sheetId" = ANY(${rows.map((r) => r.id)}::text[]) GROUP BY l."sheetId"`
    : [];
  const paidBy = new Map(paidRows.map((x) => [x.sheetId, dec(x.paid)]));
  return {
    rows: rows.map((r) => ({
      id: r.id, sheetNo: r.sheetNo, month: iso(r.month), monthLabel: monthLabel(iso(r.month)), status: r.status,
      employees: by.get(r.id)?._count ?? 0, totalNet: moneyStr(by.get(r.id)?._sum.net?.toString() ?? "0"), createdAt: r.createdAt.toISOString(),
      paid: moneyStr(paidBy.get(r.id) ?? 0),
      unpaid: r.status === "POSTED" ? moneyStr(dec(by.get(r.id)?._sum.net?.toString() ?? "0").minus(paidBy.get(r.id) ?? 0)) : null,
    })),
    total,
  };
}

export async function getSheet(id: string, actor?: AuthContext) {
  const s = await prisma.salarySheet.findUnique({ where: { id }, include: { editors: true, reversal: true, journalEntry: { select: { id: true, entryNo: true, date: true } } } });
  if (!s) throw notFound("Salary sheet");
  const lines = await sheetLines(prisma, id);
  const requests = await prisma.approvalRequest.findMany({
    where: { entityId: id, entity: { in: [SALARY_SHEET_ENTITY, SALARY_SHEET_REVERSAL_ENTITY] } },
    orderBy: { createdAt: "asc" },
    select: { id: true, type: true, status: true, reason: true, requestedById: true, decidedById: true, decisionNote: true, createdAt: true, decidedAt: true },
  });
  const users = await userNames([s.createdById, s.calculatedById, s.submittedById, s.approvedById, s.reversal?.createdById, ...s.editors.map((e) => e.userId), ...requests.flatMap((r) => [r.requestedById, r.decidedById])]);
  const name = (u: string | null | undefined) => (u ? users.get(u) ?? "" : null);
  let notIncluded: { noStructure: Listed[]; checkDates: Listed[] } | null = null;
  let stale: ReturnType<typeof describeDiff> | null = null;
  if (s.status === "DRAFT") {
    const c = await computeMonth(prisma, iso(s.month), iso(s.periodEnd));
    notIncluded = { noStructure: c.noStructure, checkDates: c.checkDates };
    const d = describeDiff(diffLines(lines, c.included));
    stale = d.added.length + d.removed.length + d.changed.length ? d : null;
  }
  const threshold = await approvalThreshold(prisma);
  const total = lines.reduce((a, l) => a.plus(dec(l.net.toString())), new D(0));
  const paymentsEver = s.status === "POSTED" ? await prisma.salaryPayment.count({ where: { sheetLine: { sheetId: id } } }) : 0;
  const pendingReversal = requests.find((r) => r.type === "SALARY_SHEET_REVERSAL" && r.status === "PENDING") ?? null;
  const ownEmployee = actor ? await employeeOfUser(prisma, actor.user.id) : null;
  const paid = await paidByLine(prisma, lines.map((l) => l.id));
  const settled = new Map(lines.map((l) => [l.id, lineSettlement(l.net.toString(), paid.get(l.id))]));
  const totalPaid = [...settled.values()].reduce((a, x) => a.plus(dec(x.paid)), new D(0));
  const payments = s.status === "POSTED" || s.status === "REVERSED"
    ? await prisma.salaryPayment.findMany({
        where: { sheetLine: { sheetId: id } }, orderBy: [{ date: "asc" }, { paymentNo: "asc" }],
        select: { id: true, paymentNo: true, date: true, amount: true, sheetLineId: true, employee: { select: { code: true, name: true } }, moneyAccount: { select: { name: true } }, reversal: { select: { reversalNo: true } } },
      })
    : [];
  return {
    id: s.id, sheetNo: s.sheetNo, month: iso(s.month), monthLabel: monthLabel(iso(s.month)), periodEnd: iso(s.periodEnd), status: s.status,
    approvableFrom: approvableFrom(iso(s.periodEnd)), calculatedAt: s.calculatedAt.toISOString(),
    createdBy: name(s.createdById), calculatedBy: name(s.calculatedById), submittedBy: name(s.submittedById), approvedBy: name(s.approvedById),
    createdById: s.createdById, approvedById: s.approvedById, approvalId: s.approvalId,
    approvedAt: s.approvedAt?.toISOString() ?? null, journalEntry: s.journalEntry ? { id: s.journalEntry.id, entryNo: s.journalEntry.entryNo } : null,
    editors: s.editors.map((e) => ({ name: name(e.userId), firstEditAt: e.firstEditAt.toISOString(), lastEditAt: e.lastEditAt.toISOString() })),
    lines: lines.map((l) => ({
      id: l.id, employeeId: l.employeeId, code: l.employee.code, name: l.employee.name, gross: l.gross.toString(), allowances: l.allowances.toString(),
      deductions: l.deductions.toString(), net: l.net.toString(), note: l.note, own: !!ownEmployee && ownEmployee === l.employeeId,
      ...settled.get(l.id)!,
      components: l.components.map((c) => ({ id: c.id, name: c.name, type: c.type, amount: c.amount.toString(), note: c.note, recurring: c.recurring, adjustsSheetId: c.adjustsSheetId })),
    })),
    total: moneyStr(total), totalPaid: moneyStr(totalPaid), totalUnpaid: moneyStr(total.minus(totalPaid)), notIncluded, stale,
    payments: payments.map((p) => ({ id: p.id, paymentNo: p.paymentNo, date: iso(p.date), amount: p.amount.toString(), lineId: p.sheetLineId, code: p.employee.code, name: p.employee.name, account: p.moneyAccount.name, reversalNo: p.reversal?.reversalNo ?? null })),
    requests: requests.map((r) => ({ ...r, requestedBy: name(r.requestedById), decidedBy: name(r.decidedById), createdAt: r.createdAt.toISOString(), decidedAt: r.decidedAt?.toISOString() ?? null })),
    reversal: s.reversal ? { id: s.reversal.id, reversalNo: s.reversal.reversalNo, date: iso(s.reversal.date), reason: s.reversal.reason, by: name(s.reversal.createdById), approvalId: s.reversal.approvalId } : null,
    threshold: moneyStr(threshold), reversalNeedsApproval: total.gt(threshold), paymentsEver, pendingReversalId: pendingReversal?.id ?? null,
    blockers: actor && s.status === "SUBMITTED" ? await approvalBlockers(prisma, actor.user.id, s) : [],
  };
}

/** Earlier posted sheets an adjustment may name (S8). */
export async function adjustableSheets(beforeMonth: string) {
  const rows = await prisma.salarySheet.findMany({ where: { status: "POSTED", month: { lt: isoToDbDate(beforeMonth) } }, select: { id: true, sheetNo: true, month: true }, orderBy: { month: "desc" }, take: 24 });
  return rows.map((r) => ({ id: r.id, sheetNo: r.sheetNo, monthLabel: monthLabel(iso(r.month)) }));
}

/** The salary approvals screen (§7.4): salary sheet, sheet reversal and (Step 6d) payment reversal requests only. */
export async function salaryApprovals(q: ListQuery & { status?: string }, actor?: AuthContext) {
  const { rows, total } = await listApprovals({ ...q, entities: [SALARY_SHEET_ENTITY, SALARY_SHEET_REVERSAL_ENTITY, SALARY_PAYMENT_ENTITY] });
  const payments = new Map((await prisma.salaryPayment.findMany({
    where: { id: { in: rows.filter((r) => r.entity === SALARY_PAYMENT_ENTITY).map((r) => r.entityId) } },
    select: { id: true, paymentNo: true, reversal: { select: { reversalNo: true } }, sheetLine: { select: { sheetId: true } } },
  })).map((p) => [p.id, p]));
  const sheetOf = (r: { entity: string; entityId: string }) => (r.entity === SALARY_PAYMENT_ENTITY ? payments.get(r.entityId)?.sheetLine.sheetId : r.entityId);
  const sheets = new Map((await prisma.salarySheet.findMany({
    where: { id: { in: rows.map(sheetOf).filter((x): x is string => !!x) } },
    select: { id: true, sheetNo: true, month: true, status: true, createdById: true, calculatedById: true, submittedById: true, periodEnd: true },
  })).map((s) => [s.id, s]));
  // Why this user may not approve a pending row (§6.2): hidden or disabled on the screen; the decision re-checks all of it.
  const blockers = new Map<string, { code: string; message: string }[]>();
  if (actor) {
    const emp = await employeeOfUser(prisma, actor.user.id);
    for (const r of rows) {
      const s = sheets.get(sheetOf(r) ?? "");
      if (r.status !== "PENDING" || !s) continue;
      if (r.type === "SALARY_PAYMENT_REVERSAL") blockers.set(r.id, await paymentReversalBlockers(prisma, actor.user.id, r));
      else if (r.type === "SALARY_SHEET") blockers.set(r.id, await approvalBlockers(prisma, actor.user.id, s));
      else if (emp && (await prisma.salarySheetLine.count({ where: { sheetId: s.id, employeeId: emp } }))) {
        blockers.set(r.id, [{ code: "OWN_LINE", message: "This sheet contains your own salary, so another user must decide its reversal (S10b)" }]);
      }
    }
  }
  return {
    rows: rows.map((r) => {
      const s = sheets.get(sheetOf(r) ?? "");
      const p = r.entity === SALARY_PAYMENT_ENTITY ? payments.get(r.entityId) : undefined;
      return {
        blockers: blockers.get(r.id) ?? [],
        id: r.id, type: r.type, status: r.status, reason: r.reason, entity: r.entity, entityId: r.entityId, decisionNote: r.decisionNote,
        requestedById: r.requestedById, requestedBy: r.requestedBy?.fullName ?? "", decidedBy: r.decidedBy?.fullName ?? null,
        createdAt: r.createdAt.toISOString(), sheetNo: s?.sheetNo ?? null, monthLabel: s ? monthLabel(iso(s.month)) : null, sheetStatus: s?.status ?? null,
        sheetId: s?.id ?? null, paymentNo: p?.paymentNo ?? null, paymentReversed: !!p?.reversal,
      };
    }),
    total,
  };
}

/** An employee's lines on every sheet, newest month first (salary:VIEW; the staff profile's salary section). */
export async function employeeSalaryLines(employeeId: string) {
  const rows = await prisma.salarySheetLine.findMany({
    where: { employeeId },
    include: { sheet: { select: { id: true, sheetNo: true, month: true, status: true } } },
    orderBy: { sheet: { month: "desc" } },
    take: 36,
  });
  const paid = await paidByLine(prisma, rows.map((l) => l.id));
  return rows.map((l) => ({
    ...lineSettlement(l.net.toString(), paid.get(l.id)),
    id: l.id, sheetId: l.sheet.id, sheetNo: l.sheet.sheetNo, monthLabel: monthLabel(iso(l.sheet.month)), status: l.sheet.status,
    gross: l.gross.toString(), allowances: l.allowances.toString(), deductions: l.deductions.toString(), net: l.net.toString(),
  }));
}
