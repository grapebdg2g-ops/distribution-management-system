import "server-only";
import { prisma, withTx, type Tx } from "../../db";
import { AppError, forbidden, notFound, rule } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import { can, type AuthContext } from "../../auth/session";
import { nextDocNumber } from "../../posting/numbering";
import { reverseJournal } from "../../posting/journal";
import { decideApprovalIn, requestApproval } from "../approvals/service";
import { approvalThreshold, reversalDate } from "../accounting/reversals";
import { assertRepActive, authorizationEvidence } from "./adjustments";
import { auditRefusal, lockRep } from "./ledger";
import { commissionPaymentReverseSchema } from "@/lib/validation/commission";
import { dec, formatBDT, moneyStr } from "@/lib/money";
import { dbDateToISO, isoToDbDate } from "@/lib/dates";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * Phase 5 Step 10a — reversal of a commission payment (OD-36, OD-38, OD-39; docs/PHASE5_STEP10A_PLAN.md §2).
 *
 * The payment and its journal lines never change; a separate document records the mirror journal (Dr the same money
 * account / Cr 2300 of the rep) for the full amount, dated by the Phase 4 D8 rule. Needs sr:APPROVE, accounting:APPROVE
 * and a reason. At or below posting.journalApprovalThreshold directly; above it by an approval request. The user who
 * recorded the payment may ask, but never reverses it nor decides the request. Refused while the rep is inactive.
 * Every attempt and outcome is audited. The database enforces the same (migration 20261222000600).
 */
export const COMMISSION_PAYMENT_ENTITY = "CommissionPayment";

export type CommissionReverseResult =
  | { status: "REVERSED"; id: string; reversalId: string; reversalNo: string; date: string }
  | { status: "PENDING_APPROVAL"; id: string; approvalId: string; threshold: string };

const recorderError = (no: string) => new AppError("FORBIDDEN", `You recorded ${no}, so another user must reverse it`, { code: "RECORDER" });

async function loadPayment(db: Tx | typeof prisma, id: string) {
  const p = await db.commissionPayment.findUnique({ where: { id }, include: { reversal: { select: { reversalNo: true } } } });
  if (!p) throw notFound("Commission payment");
  if (p.reversal) throw rule(`${p.paymentNo} is already reversed by ${p.reversal.reversalNo}`, { code: "ALREADY_REVERSED" });
  return p;
}

/** Reverse at once (≤ threshold) or ask for the independent approval (> threshold). */
export async function reverseCommissionPayment(actor: AuthContext, id: string, raw: unknown, meta: Meta): Promise<CommissionReverseResult> {
  const v = parseInput(commissionPaymentReverseSchema, raw);
  return auditRefusal(actor, { action: "REVERSE_REFUSED", entity: COMMISSION_PAYMENT_ENTITY, entityId: id, details: { reason: v.reason } }, meta, async () => {
    if (!can(actor, "sr", "APPROVE") || !can(actor, "accounting", "APPROVE")) throw forbidden("Reversing a commission payment needs both the SR approve and the accounting approve permission");
    const p = await loadPayment(prisma, id);
    const pending = await prisma.approvalRequest.findFirst({ where: { type: "COMMISSION_PAYMENT_REVERSAL", entity: COMMISSION_PAYMENT_ENTITY, entityId: id, status: "PENDING" } });
    if (pending) throw rule(`A reversal of ${p.paymentNo} is already waiting for approval`, { code: "REVERSAL_PENDING" });
    await assertRepActive(prisma, p.repId);
    const amount = dec(p.amount.toString());
    const threshold = await approvalThreshold(prisma);
    if (amount.gt(threshold)) {
      const r = await requestApproval(actor, {
        type: "COMMISSION_PAYMENT_REVERSAL", entity: COMMISSION_PAYMENT_ENTITY, entityId: id,
        reason: `Reverse commission payment ${p.paymentNo} (${formatBDT(moneyStr(amount))}): ${v.reason}`,
        payload: { reason: v.reason, amount: moneyStr(amount), docNo: p.paymentNo },
      }, meta);
      await audit(prisma, {
        userId: actor.user.id, action: "REVERSE_REQUESTED", entity: COMMISSION_PAYMENT_ENTITY, entityId: id,
        after: { no: p.paymentNo, reason: v.reason, approvalId: r.id, threshold: moneyStr(threshold), recorderId: p.createdById, authorization: await authorizationEvidence(prisma, actor.user.id) },
        ...meta,
      });
      return { status: "PENDING_APPROVAL" as const, id, approvalId: r.id, threshold: moneyStr(threshold) };
    }
    return withTx(async (tx) => ({ status: "REVERSED" as const, id, ...(await applyReversal(tx, actor, id, { reason: v.reason, approvalRequestId: null }, meta)) }));
  });
}

/** Write the reversal document and its mirror journal, re-checking every rule under the rep lock. */
async function applyReversal(tx: Tx, actor: AuthContext, id: string, opts: { reason: string; approvalRequestId: string | null }, meta: Meta) {
  const head = await tx.commissionPayment.findUnique({ where: { id }, select: { repId: true } });
  if (!head) throw notFound("Commission payment");
  await lockRep(tx, head.repId);
  const p = await loadPayment(tx, id);
  if (p.createdById === actor.user.id) throw recorderError(p.paymentNo);
  await assertRepActive(tx, p.repId);
  const threshold = await approvalThreshold(tx);
  if (!opts.approvalRequestId && dec(p.amount.toString()).gt(threshold)) {
    throw new AppError("BUSINESS_RULE", `Reversals above ${formatBDT(moneyStr(threshold))} need approval by another user`, { code: "APPROVAL_REQUIRED" });
  }
  const date = await reversalDate(tx, dbDateToISO(p.date)); // D8
  const reversalNo = await nextDocNumber(tx, "COMMISSION_PAYMENT_REVERSAL", date);
  const rev = await reverseJournal(tx, p.journalEntryId, { date, reason: `Commission payment ${p.paymentNo} reversed by ${reversalNo}: ${opts.reason}`, userId: actor.user.id, approvalRequestId: opts.approvalRequestId });
  const row = await tx.commissionPaymentReversal.create({
    data: { reversalNo, date: isoToDbDate(date), paymentId: id, reason: opts.reason, approvalId: opts.approvalRequestId, createdById: actor.user.id, journalEntryId: rev.id },
  });
  await audit(tx, {
    userId: actor.user.id, action: "REVERSE", entity: COMMISSION_PAYMENT_ENTITY, entityId: id,
    after: {
      no: p.paymentNo, reversalId: row.id, reversalNo, date, reason: opts.reason, reversalEntryNo: rev.entryNo, path: opts.approvalRequestId ? "request" : "direct",
      approvalRequestId: opts.approvalRequestId, recorderId: p.createdById, originalDate: dbDateToISO(p.date), authorization: await authorizationEvidence(tx, actor.user.id),
    },
    ...meta,
  });
  return { reversalId: row.id, reversalNo, date };
}

/** The Approvals decision for a commission payment reversal request: approve = reverse in the same transaction, or reject. */
export async function decideCommissionPaymentReversal(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  const req = await prisma.approvalRequest.findUnique({ where: { id: approvalId }, select: { entityId: true } });
  if (!req) throw notFound("Approval request");
  return auditRefusal(actor, { action: "REVERSE_REFUSED", entity: COMMISSION_PAYMENT_ENTITY, entityId: req.entityId, details: { approvalId, decision } }, meta, () => withTx(async (tx) => {
    // decideApprovalIn: requester ≠ decider, canDecide and the record-level check (the recorder never decides, OD-38).
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    if (updated.type !== "COMMISSION_PAYMENT_REVERSAL" || updated.entity !== COMMISSION_PAYMENT_ENTITY) throw new AppError("INTERNAL", "Not a commission payment reversal request");
    if (decision === "APPROVED") {
      const payload = (updated.payload ?? {}) as { reason?: string };
      await applyReversal(tx, actor, updated.entityId, { reason: payload.reason || updated.reason, approvalRequestId: updated.id }, meta);
    } else {
      await audit(tx, { userId: actor.user.id, action: "REVERSE_REJECTED", entity: COMMISSION_PAYMENT_ENTITY, entityId: updated.entityId, after: { approvalId: updated.id, note, authorization: await authorizationEvidence(tx, actor.user.id) }, ...meta });
    }
    return updated;
  }));
}
