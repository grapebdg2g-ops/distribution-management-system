import "server-only";
import { prisma, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import { nextDocNumber } from "../../posting/numbering";
import { reverseJournal } from "../../posting/journal";
import { decideApprovalIn, requestApproval } from "../approvals/service";
import { approvalThreshold, reversalDate } from "../accounting/reversals";
import { paymentReverseSchema } from "@/lib/validation/salary";
import { monthLabel } from "@/lib/salary-calc";
import { dec, moneyStr } from "@/lib/money";
import { dbDateToISO, isoToDbDate } from "@/lib/dates";
import { auditSalaryRefusal, employeeOfUser, salaryAuthorizationEvidence, salaryTx, SALARY_PAYMENT_ENTITY, type Meta } from "./shared";

/**
 * Phase 5 Step 6d — salary payment reversal (S9, S10, P5, Q1, Q3, C3, OD-7; docs/PHASE5_STEP6D_PLAN.md §3).
 *
 * A payment is reversed only by a reversal document with the mirror of its journal (Phase 4 D8 date); the payment and
 * its journal stay unchanged and the line's unpaid rises again (the sheet stays POSTED and is still never reversed as a
 * whole, P3). Needs salary:APPROVE and a reason. At or below posting.journalApprovalThreshold (on the payment amount)
 * a direct reversal, never by the user who recorded the payment (P5) nor by the paid employee's own login (Q3). Above
 * it a SALARY_PAYMENT_REVERSAL request (entity SalaryPayment): the recorder (Q1) and the payee's login (OD-7) may ask;
 * an independent approver — neither of them — decides, and approving records the reversal in the same transaction.
 * The database enforces the same (migration 20261220000900: dms_guard_salary_payment_reversal, dms_may_decide).
 */

export type PaymentReverseResult =
  | { status: "REVERSED"; id: string; reversalId: string; reversalNo: string; date: string }
  | { status: "PENDING_APPROVAL"; id: string; approvalId: string; threshold: string };

const RECORDER = (no: string) => `You recorded ${no}, so another user must reverse it (P5)`;
const OWN = "This payment is your own salary, so another user must reverse it (Q3)";

async function loadPayment(db: Tx | typeof prisma, id: string) {
  const p = await db.salaryPayment.findUnique({ where: { id }, include: { reversal: { select: { reversalNo: true } }, sheetLine: { select: { sheet: { select: { month: true } } } } } });
  if (!p) throw notFound("Salary payment");
  if (p.reversal) throw rule(`${p.paymentNo} is already reversed by ${p.reversal.reversalNo}`, { code: "ALREADY_REVERSED" });
  return p;
}

/** Reverse directly (≤ threshold) or ask for the independent approval (> threshold). */
export async function reversePayment(actor: AuthContext, paymentId: string, raw: unknown, meta: Meta): Promise<PaymentReverseResult> {
  const v = parseInput(paymentReverseSchema, raw);
  return auditSalaryRefusal(actor, { action: "REVERSE_REFUSED", entity: SALARY_PAYMENT_ENTITY, entityId: paymentId, details: { reason: v.reason } }, meta, async () => {
    if (!can(actor, "salary", "APPROVE")) throw forbidden("Reversing a salary payment needs the salary approve permission");
    const p = await loadPayment(prisma, paymentId);
    const pending = await prisma.approvalRequest.findFirst({ where: { type: "SALARY_PAYMENT_REVERSAL", entity: SALARY_PAYMENT_ENTITY, entityId: paymentId, status: "PENDING" } });
    if (pending) throw rule(`A reversal of ${p.paymentNo} is already waiting for approval`, { code: "REVERSAL_PENDING" });
    const threshold = await approvalThreshold(prisma);
    if (dec(p.amount.toString()).gt(threshold)) {
      // Q1: the recorder may ask; OD-7: the payee's login may ask. Neither may decide (decideApprovalIn, dms_may_decide).
      const month = dbDateToISO(p.sheetLine.sheet.month);
      const r = await requestApproval(actor, {
        type: "SALARY_PAYMENT_REVERSAL", entity: SALARY_PAYMENT_ENTITY, entityId: paymentId,
        reason: `Reverse salary payment ${p.paymentNo} — ${monthLabel(month)}`,
        payload: { paymentNo: p.paymentNo, month: month.slice(0, 7), reason: v.reason },
      }, meta);
      await audit(prisma, {
        userId: actor.user.id, action: "REVERSE_REQUESTED", entity: SALARY_PAYMENT_ENTITY, entityId: paymentId,
        after: {
          paymentNo: p.paymentNo, reason: v.reason, approvalId: r.id, threshold: moneyStr(threshold), recorderId: p.createdById,
          authorization: await salaryAuthorizationEvidence(prisma, actor.user.id),
        },
        ...meta,
      });
      return { status: "PENDING_APPROVAL" as const, id: paymentId, approvalId: r.id, threshold: moneyStr(threshold) };
    }
    if (p.createdById === actor.user.id) throw new AppError("FORBIDDEN", RECORDER(p.paymentNo), { code: "SALARY_RECORDER" });
    if ((await employeeOfUser(prisma, actor.user.id)) === p.employeeId) throw new AppError("FORBIDDEN", OWN, { code: "SALARY_OWN_PAYMENT" });
    return salaryTx(actor, async (tx) => ({ status: "REVERSED" as const, id: paymentId, ...(await applyPaymentReversal(tx, actor, paymentId, { reason: v.reason, approvalRequestId: null }, meta)) }));
  });
}

/** Write the reversal document and its mirror journal, re-checking every rule under the line lock. */
async function applyPaymentReversal(tx: Tx, actor: AuthContext, paymentId: string, opts: { reason: string; approvalRequestId: string | null }, meta: Meta) {
  const head = await tx.salaryPayment.findUnique({ where: { id: paymentId }, select: { sheetLineId: true } });
  if (!head) throw notFound("Salary payment");
  await tx.$queryRaw`SELECT "id" FROM "salary_sheet_lines" WHERE "id" = ${head.sheetLineId} FOR UPDATE`;
  const p = await loadPayment(tx, paymentId);
  // The executor is never the recorder (P5) nor the payee's login (Q3), on either path.
  if (p.createdById === actor.user.id) throw new AppError("FORBIDDEN", RECORDER(p.paymentNo), { code: "SALARY_RECORDER" });
  if ((await employeeOfUser(tx, actor.user.id)) === p.employeeId) throw new AppError("FORBIDDEN", OWN, { code: "SALARY_OWN_PAYMENT" });
  const threshold = await approvalThreshold(tx);
  if (!opts.approvalRequestId && dec(p.amount.toString()).gt(threshold)) {
    throw new AppError("BUSINESS_RULE", "Reversing this salary payment needs an independent approval", { code: "APPROVAL_REQUIRED" });
  }
  const date = await reversalDate(tx, dbDateToISO(p.date)); // D8
  const reversalNo = await nextDocNumber(tx, "SALARY_PAYMENT_REVERSAL", date);
  const rev = await reverseJournal(tx, p.journalEntryId, { date, reason: `salary payment ${p.paymentNo} reversed by ${reversalNo}`, userId: actor.user.id, approvalRequestId: opts.approvalRequestId });
  const row = await tx.salaryPaymentReversal.create({
    data: { reversalNo, paymentId, reason: opts.reason, date: isoToDbDate(date), approvalId: opts.approvalRequestId, createdById: actor.user.id, journalEntryId: rev.id },
  });
  await audit(tx, {
    userId: actor.user.id, action: "REVERSE", entity: SALARY_PAYMENT_ENTITY, entityId: paymentId,
    after: {
      paymentNo: p.paymentNo, reversalId: row.id, reversalNo, date, reason: opts.reason, reversalEntryNo: rev.entryNo,
      path: opts.approvalRequestId ? "request" : "direct", approvalRequestId: opts.approvalRequestId, recorderId: p.createdById,
      authorization: await salaryAuthorizationEvidence(tx, actor.user.id),
    },
    ...meta,
  });
  return { reversalId: row.id, reversalNo, date };
}

/** The Approvals decision for a payment reversal request: approve = reverse in the same transaction, or reject. */
export async function decidePaymentReversal(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  const req = await prisma.approvalRequest.findUnique({ where: { id: approvalId }, select: { entityId: true } });
  if (!req) throw notFound("Approval request");
  return auditSalaryRefusal(actor, { action: "REVERSE_REFUSED", entity: SALARY_PAYMENT_ENTITY, entityId: req.entityId, details: { approvalId, decision } }, meta, () => salaryTx(actor, async (tx) => {
    // decideApprovalIn: requester ≠ decider, canDecide and the record-level check (recorder, payee; §5.4).
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    if (updated.type !== "SALARY_PAYMENT_REVERSAL" || updated.entity !== SALARY_PAYMENT_ENTITY) throw new AppError("INTERNAL", "Not a salary payment reversal request");
    if (decision === "APPROVED") {
      const payload = (updated.payload ?? {}) as { reason?: string };
      await applyPaymentReversal(tx, actor, updated.entityId, { reason: payload.reason || updated.reason, approvalRequestId: updated.id }, meta);
    } else {
      await audit(tx, { userId: actor.user.id, action: "REVERSE_REJECTED", entity: SALARY_PAYMENT_ENTITY, entityId: updated.entityId, after: { approvalId: updated.id, note, authorization: await salaryAuthorizationEvidence(tx, actor.user.id) }, ...meta });
    }
    return updated;
  }));
}
