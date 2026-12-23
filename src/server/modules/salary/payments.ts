import "server-only";
import { randomUUID } from "node:crypto";
import { prisma, Prisma, type Db, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import type { ListQuery } from "../../http/handler";
import { nextDocNumber } from "../../posting/numbering";
import { postJournal } from "../../posting/journal";
import { assertFundsAvailable } from "../../posting/funds";
import { assertNotFuture } from "../purchases/service";
import { approvalThreshold } from "../accounting/reversals";
import { paymentSchema, paySheetSchema } from "@/lib/validation/salary";
import { monthLabel } from "@/lib/salary-calc";
import { D, dec, formatBDT, money, moneyStr, type Dec } from "@/lib/money";
import { dbDateToISO, isoToDMY, isoToDbDate } from "@/lib/dates";
import {
  auditSalaryRefusal, employeeOfUser, salaryAuthorizationEvidence, salaryTx, SALARY_PAYMENT_ENTITY, SALARY_SHEET_ENTITY, type Meta,
} from "./shared";
import { userNames } from "./structures";

/**
 * Phase 5 Step 6d — salary payments (S5-pay, S6, S10b; docs/PHASE5_STEP6D_PLAN.md §3).
 *
 * A payment settles part or all of one posted sheet line: Dr 2410 Salaries Payable (Payroll) / Cr the money account,
 * the employee on both lines, never above the line's unpaid net (S6), dated from the month's last day to today, never
 * recorded by the paid employee's own login (S10b). The cash / bank overdraw policy applies unchanged. Pay sheet (OD-9)
 * pays every line's full unpaid amount in one transaction, skipping the actor's own line and lines with nothing
 * unpaid. Paid and unpaid are derived from the payments and their reversals, never stored. The database enforces the
 * same (migration 20261220000900: dms_guard_salary_payment, dms_check_salary_payment).
 */

const iso = (d: Date) => dbDateToISO(d);
const OWN = "This is your own salary, so another user must record its payment (S10b)";

/** Paid on each line: payments less reversed payments, and the reversed part (never stored). */
export async function paidByLine(db: Db, lineIds: string[]) {
  const out = new Map<string, { paid: Dec; reversed: Dec; payments: number }>();
  if (!lineIds.length) return out;
  const rows = await (db as Tx).$queryRaw<{ lineId: string; gross: string; reversed: string; n: number }[]>`
    SELECT p."sheetLineId" AS "lineId", SUM(p."amount")::text AS gross,
           COALESCE(SUM(p."amount") FILTER (WHERE r."id" IS NOT NULL), 0)::text AS reversed, COUNT(*)::int AS n
      FROM "salary_payments" p LEFT JOIN "salary_payment_reversals" r ON r."paymentId" = p."id"
     WHERE p."sheetLineId" = ANY(${lineIds}::text[])
     GROUP BY p."sheetLineId"`;
  for (const r of rows) out.set(r.lineId, { paid: dec(r.gross).minus(dec(r.reversed)), reversed: dec(r.reversed), payments: r.n });
  return out;
}

/** Paid / reversed / unpaid of one line, as strings. */
export function lineSettlement(net: string | Dec, p?: { paid: Dec; reversed: Dec; payments: number }) {
  const paid = p?.paid ?? new D(0);
  return { paid: moneyStr(paid), reversed: moneyStr(p?.reversed ?? 0), unpaid: moneyStr(dec(net.toString()).minus(paid)), payments: p?.payments ?? 0 };
}

async function activeMoneyAccount(tx: Tx, id: string) {
  const acc = await tx.moneyAccount.findUnique({ where: { id } });
  if (!acc || !acc.isActive) throw new AppError("VALIDATION_ERROR", "Select an active cash or bank account", { fieldErrors: { moneyAccountId: ["Select an active account"] } });
  return acc;
}

function assertPaymentDate(date: string, periodEnd: Date) {
  assertNotFuture(date);
  if (date < iso(periodEnd)) {
    throw new AppError("VALIDATION_ERROR", `Salary for this month can be paid from ${isoToDMY(iso(periodEnd))}`, { fieldErrors: { date: [`From ${isoToDMY(iso(periodEnd))}`] } });
  }
}

type LockedLine = { id: string; sheetId: string; employeeId: string; net: Prisma.Decimal; employee: { code: string; name: string }; sheet: { sheetNo: string; month: Date; periodEnd: Date; status: string } };

/** Write one payment (number, journal, row, audit) for a locked line; the caller has checked every rule. */
async function writePayment(
  tx: Tx, actor: AuthContext, line: LockedLine, acc: { id: string; coaId: string; name: string },
  v: { amount: Dec; date: string; reference: string | null; note: string | null; overdrawReason: string | null; checkFunds: boolean; via: "single" | "sheet" }, meta: Meta,
) {
  const id = randomUUID();
  const paymentNo = await nextDocNumber(tx, "SALARY_PAYMENT", v.date);
  if (v.checkFunds) {
    await assertFundsAvailable(tx, actor, {
      date: v.date, outflows: [{ moneyAccountId: acc.id, amount: v.amount }],
      document: `Salary payment ${paymentNo}`, entity: SALARY_PAYMENT_ENTITY, entityId: id, override: { reason: v.overdrawReason }, meta,
    });
  }
  const label = monthLabel(iso(line.sheet.month));
  const je = await postJournal(tx, {
    date: v.date, source: "SALARY_PAYMENT", sourceId: id, userId: actor.user.id,
    narration: `Salary payment ${paymentNo} — ${label}${v.reference ? ` (ref ${v.reference})` : ""}`,
    lines: [
      { account: { key: "PAYROLL_PAYABLE" }, debit: v.amount, employeeId: line.employeeId },
      { account: { id: acc.coaId }, credit: v.amount, employeeId: line.employeeId },
    ],
  });
  await tx.salaryPayment.create({
    data: {
      id, paymentNo, date: isoToDbDate(v.date), sheetLineId: line.id, employeeId: line.employeeId, moneyAccountId: acc.id,
      amount: moneyStr(v.amount), reference: v.reference, note: v.note, createdById: actor.user.id, journalEntryId: je.id,
    },
  });
  await audit(tx, {
    userId: actor.user.id, action: "PAY", entity: SALARY_PAYMENT_ENTITY, entityId: id,
    after: {
      paymentNo, sheetNo: line.sheet.sheetNo, month: iso(line.sheet.month).slice(0, 7), sheetLineId: line.id, date: v.date, amount: moneyStr(v.amount),
      moneyAccount: acc.name, journalEntryNo: je.entryNo, via: v.via, authorization: await salaryAuthorizationEvidence(tx, actor.user.id),
    },
    ...meta,
  });
  return { id, paymentNo, journalEntryNo: je.entryNo };
}

/**
 * The sheet row FOR SHARE, then the line FOR UPDATE. A whole-sheet reversal takes the sheet row FOR UPDATE, so a
 * payment and a sheet reversal never run side by side: whichever commits second sees the other (P3 / NOT_POSTED).
 * Payments on other lines of the same sheet still run in parallel.
 */
async function lockSheetShared(tx: Tx, sheetId: string) {
  await tx.$queryRaw`SELECT "id" FROM "salary_sheets" WHERE "id" = ${sheetId} FOR SHARE`;
}

async function lockLine(tx: Tx, lineId: string): Promise<LockedLine> {
  const head = await tx.salarySheetLine.findUnique({ where: { id: lineId }, select: { sheetId: true } });
  if (!head) throw notFound("Salary sheet line");
  await lockSheetShared(tx, head.sheetId);
  await tx.$queryRaw`SELECT "id" FROM "salary_sheet_lines" WHERE "id" = ${lineId} FOR UPDATE`;
  return tx.salarySheetLine.findUniqueOrThrow({
    where: { id: lineId },
    select: { id: true, sheetId: true, employeeId: true, net: true, employee: { select: { code: true, name: true } }, sheet: { select: { sheetNo: true, month: true, periodEnd: true, status: true } } },
  });
}

/** One payment on one posted sheet line (S5-pay, S6, S10b). */
export async function recordPayment(actor: AuthContext, raw: unknown, meta: Meta) {
  const v = parseInput(paymentSchema, raw);
  return auditSalaryRefusal(actor, { action: "PAY_REFUSED", entity: SALARY_PAYMENT_ENTITY, entityId: v.sheetLineId, details: { sheetLineId: v.sheetLineId } }, meta, async () => {
    if (!can(actor, "salary", "POST")) throw forbidden("Recording a salary payment needs the salary post permission");
    const amount = money(dec(v.amount));
    return salaryTx(actor, async (tx) => {
      const line = await lockLine(tx, v.sheetLineId);
      if (line.sheet.status !== "POSTED") throw rule(`Salary is paid only on a posted sheet; ${line.sheet.sheetNo} is ${line.sheet.status.toLowerCase()}`, { code: "NOT_POSTED" });
      if ((await employeeOfUser(tx, actor.user.id)) === line.employeeId) throw forbidden(OWN);
      assertPaymentDate(v.date, line.sheet.periodEnd);
      const acc = await activeMoneyAccount(tx, v.moneyAccountId);
      const unpaid = dec(lineSettlement(line.net, (await paidByLine(tx, [line.id])).get(line.id)).unpaid);
      if (amount.gt(unpaid)) {
        throw new AppError("VALIDATION_ERROR", unpaid.lte(0) ? "Nothing is left unpaid on this line" : `More than the unpaid salary of ${formatBDT(moneyStr(unpaid))}`, {
          fieldErrors: { amount: [unpaid.lte(0) ? "Nothing unpaid" : `At most ${formatBDT(moneyStr(unpaid))}`] },
        });
      }
      const p = await writePayment(tx, actor, line, acc, { amount, date: v.date, reference: v.reference, note: v.note, overdrawReason: v.overdrawReason, checkFunds: true, via: "single" }, meta);
      return { ...p, unpaidAfter: moneyStr(unpaid.minus(amount)) };
    });
  });
}

export type PaySheetResult = {
  sheetId: string; total: string;
  payments: { id: string; paymentNo: string; lineId: string; code: string; name: string; amount: string }[];
  skipped: { lineId: string; code: string; name: string; reason: "OWN_LINE" | "NOTHING_UNPAID"; message: string }[];
};

/** What Pay sheet would do now (OD-9), for the confirmation on the sheet page. */
export async function paySheetPreview(sheetId: string, actor: AuthContext) {
  const lines = await prisma.salarySheetLine.findMany({ where: { sheetId }, select: { id: true, employeeId: true, net: true, employee: { select: { code: true, name: true } } }, orderBy: { employee: { code: "asc" } } });
  return planSheet(prisma, actor, lines);
}

async function planSheet(db: Db, actor: AuthContext, lines: { id: string; employeeId: string; net: Prisma.Decimal; employee: { code: string; name: string } }[]) {
  const own = await employeeOfUser(db, actor.user.id);
  const paid = await paidByLine(db, lines.map((l) => l.id));
  const pay: { lineId: string; code: string; name: string; amount: Dec }[] = [];
  const skipped: PaySheetResult["skipped"] = [];
  for (const l of lines) {
    const unpaid = dec(lineSettlement(l.net, paid.get(l.id)).unpaid);
    if (own && own === l.employeeId) skipped.push({ lineId: l.id, code: l.employee.code, name: l.employee.name, reason: "OWN_LINE", message: "Your own salary — another user must pay it (S10b)" });
    else if (unpaid.lte(0)) skipped.push({ lineId: l.id, code: l.employee.code, name: l.employee.name, reason: "NOTHING_UNPAID", message: "Nothing unpaid" });
    else pay.push({ lineId: l.id, code: l.employee.code, name: l.employee.name, amount: unpaid });
  }
  return { pay, skipped, total: pay.reduce((a, x) => a.plus(x.amount), new D(0)) };
}

/** Pay sheet (OD-9): every line's full unpaid amount, one account, date and reference; all or nothing. */
export async function paySheet(actor: AuthContext, sheetId: string, raw: unknown, meta: Meta): Promise<PaySheetResult> {
  const v = parseInput(paySheetSchema, raw);
  return auditSalaryRefusal(actor, { action: "PAY_SHEET_REFUSED", entity: SALARY_SHEET_ENTITY, entityId: sheetId }, meta, async () => {
    if (!can(actor, "salary", "POST")) throw forbidden("Recording salary payments needs the salary post permission");
    return salaryTx(actor, async (tx) => {
      await lockSheetShared(tx, sheetId);
      const sheet = await tx.salarySheet.findUnique({ where: { id: sheetId }, select: { id: true, sheetNo: true, month: true, periodEnd: true, status: true } });
      if (!sheet) throw notFound("Salary sheet");
      await tx.$queryRaw`SELECT "id" FROM "salary_sheet_lines" WHERE "sheetId" = ${sheetId} ORDER BY "id" FOR UPDATE`;
      if (sheet.status !== "POSTED") throw rule(`Salary is paid only on a posted sheet; ${sheet.sheetNo} is ${sheet.status.toLowerCase()}`, { code: "NOT_POSTED" });
      assertPaymentDate(v.date, sheet.periodEnd);
      const acc = await activeMoneyAccount(tx, v.moneyAccountId);
      const lines = await tx.salarySheetLine.findMany({
        where: { sheetId }, orderBy: { employee: { code: "asc" } },
        select: { id: true, sheetId: true, employeeId: true, net: true, employee: { select: { code: true, name: true } } },
      });
      const plan = await planSheet(tx, actor, lines);
      if (!plan.pay.length) throw rule("Nothing on this sheet is left for you to pay", { code: "NOTHING_TO_PAY" });
      await assertFundsAvailable(tx, actor, {
        date: v.date, outflows: [{ moneyAccountId: acc.id, amount: plan.total }],
        document: `Pay sheet ${sheet.sheetNo}`, entity: SALARY_SHEET_ENTITY, entityId: sheetId, override: { reason: v.overdrawReason }, meta,
      });
      const byId = new Map(lines.map((l) => [l.id, l]));
      const payments: PaySheetResult["payments"] = [];
      for (const x of plan.pay) {
        const l = byId.get(x.lineId)!;
        const p = await writePayment(tx, actor, { ...l, sheet }, acc, { amount: x.amount, date: v.date, reference: v.reference, note: null, overdrawReason: null, checkFunds: false, via: "sheet" }, meta);
        payments.push({ id: p.id, paymentNo: p.paymentNo, lineId: x.lineId, code: x.code, name: x.name, amount: moneyStr(x.amount) });
      }
      await audit(tx, {
        userId: actor.user.id, action: "PAY_SHEET", entity: SALARY_SHEET_ENTITY, entityId: sheetId,
        after: {
          sheetNo: sheet.sheetNo, month: iso(sheet.month).slice(0, 7), date: v.date, moneyAccount: acc.name, total: moneyStr(plan.total),
          payments: payments.map((p) => p.paymentNo), skipped: plan.skipped.map((s) => ({ lineId: s.lineId, reason: s.reason })),
          authorization: await salaryAuthorizationEvidence(tx, actor.user.id),
        },
        ...meta,
      });
      return { sheetId, total: moneyStr(plan.total), payments, skipped: plan.skipped };
    }, { timeout: 60_000 });
  });
}

// ───────────────────────────── Reads (salary:VIEW) ─────────────────────────────

export type PaymentListQuery = ListQuery & { month?: string; employeeId?: string; accountId?: string; status?: string };

const paymentInclude = {
  employee: { select: { id: true, code: true, name: true } },
  moneyAccount: { select: { id: true, name: true } },
  sheetLine: { select: { id: true, net: true, sheet: { select: { id: true, sheetNo: true, month: true, status: true } } } },
  journalEntry: { select: { id: true, entryNo: true } },
  reversal: { include: { journalEntry: { select: { id: true, entryNo: true } } } },
} satisfies Prisma.SalaryPaymentInclude;

export async function listPayments(q: PaymentListQuery) {
  const pendingIds = (await prisma.approvalRequest.findMany({ where: { type: "SALARY_PAYMENT_REVERSAL", entity: SALARY_PAYMENT_ENTITY, status: "PENDING" }, select: { entityId: true } })).map((r) => r.entityId);
  const s = q.search?.trim();
  const where: Prisma.SalaryPaymentWhereInput = {
    ...(q.month && /^\d{4}-\d{2}$/.test(q.month) ? { sheetLine: { sheet: { month: isoToDbDate(`${q.month}-01`) } } } : {}),
    ...(q.employeeId ? { employeeId: q.employeeId } : {}),
    ...(q.accountId ? { moneyAccountId: q.accountId } : {}),
    ...(q.status === "PAID" ? { reversal: null, id: { notIn: pendingIds } } : q.status === "REVERSED" ? { reversal: { isNot: null } } : q.status === "PENDING" ? { id: { in: pendingIds } } : {}),
    ...(s ? { OR: [{ paymentNo: { contains: s, mode: "insensitive" } }, { reference: { contains: s, mode: "insensitive" } }, { employee: { name: { contains: s, mode: "insensitive" } } }, { employee: { code: { contains: s, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.salaryPayment.findMany({ where, include: paymentInclude, orderBy: [{ date: "desc" }, { paymentNo: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.salaryPayment.count({ where }),
  ]);
  const users = await userNames(rows.map((r) => r.createdById));
  const pending = new Set(pendingIds);
  return { rows: rows.map((r) => shape(r, users, pending.has(r.id))), total };
}

type PaymentRow = Prisma.SalaryPaymentGetPayload<{ include: typeof paymentInclude }>;

function shape(r: PaymentRow, users: Map<string, string>, pending: boolean) {
  return {
    id: r.id, paymentNo: r.paymentNo, date: iso(r.date), amount: r.amount.toString(), reference: r.reference, note: r.note,
    employee: r.employee, moneyAccount: r.moneyAccount, createdById: r.createdById, createdBy: users.get(r.createdById) ?? "",
    sheet: { id: r.sheetLine.sheet.id, sheetNo: r.sheetLine.sheet.sheetNo, month: iso(r.sheetLine.sheet.month), monthLabel: monthLabel(iso(r.sheetLine.sheet.month)), status: r.sheetLine.sheet.status },
    hasPayslip: r.sheetLine.sheet.status === "POSTED" && r.sheetLine.net.gt(0),
    sheetLineId: r.sheetLine.id, journalEntry: r.journalEntry,
    status: r.reversal ? ("REVERSED" as const) : pending ? ("REVERSAL_PENDING" as const) : ("PAID" as const),
  };
}

export async function getPayment(id: string, actor?: AuthContext) {
  const r = await prisma.salaryPayment.findUnique({ where: { id }, include: paymentInclude });
  if (!r) throw notFound("Salary payment");
  const requests = await prisma.approvalRequest.findMany({
    where: { type: "SALARY_PAYMENT_REVERSAL", entity: SALARY_PAYMENT_ENTITY, entityId: id }, orderBy: { createdAt: "asc" },
    select: { id: true, status: true, reason: true, requestedById: true, decidedById: true, decisionNote: true, createdAt: true, decidedAt: true },
  });
  const users = await userNames([r.createdById, r.reversal?.createdById, ...requests.flatMap((x) => [x.requestedById, x.decidedById])].filter((x): x is string => !!x));
  const pending = requests.find((x) => x.status === "PENDING") ?? null;
  const threshold = await approvalThreshold(prisma);
  const needsApproval = dec(r.amount.toString()).gt(threshold);
  const settlement = lineSettlement(r.sheetLine.net, (await paidByLine(prisma, [r.sheetLine.id])).get(r.sheetLine.id));
  const me = actor?.user.id;
  const ownEmployee = actor ? await employeeOfUser(prisma, actor.user.id) : null;
  const isRecorder = !!me && me === r.createdById;
  const isPayee = !!ownEmployee && ownEmployee === r.employeeId;
  return {
    ...shape(r, users, !!pending),
    line: { net: r.sheetLine.net.toString(), ...settlement },
    reversal: r.reversal ? {
      id: r.reversal.id, reversalNo: r.reversal.reversalNo, date: iso(r.reversal.date), reason: r.reversal.reason,
      by: users.get(r.reversal.createdById) ?? "", approvalId: r.reversal.approvalId, journalEntry: r.reversal.journalEntry,
    } : null,
    requests: requests.map((x) => ({ ...x, requestedBy: users.get(x.requestedById) ?? "", decidedBy: x.decidedById ? users.get(x.decidedById) ?? "" : null, createdAt: x.createdAt.toISOString(), decidedAt: x.decidedAt?.toISOString() ?? null })),
    pendingReversalId: pending?.id ?? null, threshold: moneyStr(threshold), reversalNeedsApproval: needsApproval,
    viewer: { isRecorder, isPayee },
  };
}

/** Lines of posted sheets with unpaid > 0 (OD-10: the on-screen Unpaid list; the formal report is 6e). */
export async function unpaidLines(q: { month?: string; employeeId?: string } = {}) {
  const lines = await prisma.salarySheetLine.findMany({
    where: {
      sheet: { status: "POSTED", ...(q.month && /^\d{4}-\d{2}$/.test(q.month) ? { month: isoToDbDate(`${q.month}-01`) } : {}) },
      ...(q.employeeId ? { employeeId: q.employeeId } : {}),
    },
    select: { id: true, employeeId: true, net: true, employee: { select: { code: true, name: true } }, sheet: { select: { id: true, sheetNo: true, month: true, periodEnd: true } } },
    orderBy: [{ sheet: { month: "asc" } }, { employee: { code: "asc" } }],
    take: 2000,
  });
  const paid = await paidByLine(prisma, lines.map((l) => l.id));
  const rows = lines
    .map((l) => ({
      lineId: l.id, employeeId: l.employeeId, code: l.employee.code, name: l.employee.name,
      sheetId: l.sheet.id, sheetNo: l.sheet.sheetNo, month: iso(l.sheet.month), monthLabel: monthLabel(iso(l.sheet.month)), periodEnd: iso(l.sheet.periodEnd),
      net: l.net.toString(), ...lineSettlement(l.net, paid.get(l.id)),
    }))
    .filter((r) => dec(r.unpaid).gt(0));
  return { rows, total: moneyStr(rows.reduce((a, r) => a.plus(dec(r.unpaid)), new D(0))) };
}

/** Active cash / bank accounts for the payment dialogs. */
export async function paymentAccounts() {
  return prisma.moneyAccount.findMany({ where: { isActive: true }, select: { id: true, name: true, kind: true }, orderBy: { name: "asc" } });
}
