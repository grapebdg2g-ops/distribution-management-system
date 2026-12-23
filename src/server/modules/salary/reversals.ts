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
import { sheetReverseSchema } from "@/lib/validation/salary";
import { monthLabel, reversalNeedsApproval } from "@/lib/salary-calc";
import { dec, moneyStr } from "@/lib/money";
import { dbDateToISO, isoToDbDate } from "@/lib/dates";
import {
  auditSalaryRefusal, employeeOfUser, salaryAuthorizationEvidence, salaryTx, SALARY_SHEET_ENTITY, SALARY_SHEET_REVERSAL_ENTITY, type Meta,
} from "./shared";

/**
 * Phase 5 Step 6c — whole salary sheet reversal (S8, P1, P3, C2, O1, OD-1; docs/PHASE5_STEP6C_PLAN.md §8).
 *
 * A posted sheet is reversed only by a separate reversal document with the mirror of its journal (Phase 4 D8 date);
 * the sheet, its lines and its journal stay unchanged and the sheet is marked REVERSED, after which a new sheet may be
 * generated for the month. Never once any payment was recorded on the sheet, even one later reversed (P3). Needs
 * salary:APPROVE and a reason. At or below posting.journalApprovalThreshold (on the sheet journal's total) a direct
 * reversal, never by the sheet's original poster; above it a SALARY_SHEET_REVERSAL request decided by another user
 * (O1: the original poster may approve another user's request). OD-1: a user whose own salary is on the sheet neither
 * reverses it directly nor approves its reversal request (asking for one above the threshold is not restricted). Every attempt and outcome is audited with the authorization evidence.
 * The database enforces the same (migrations 20261220000900 and 20261220001100).
 */

export type SheetReverseResult =
  | { status: "REVERSED"; id: string; reversalId: string; reversalNo: string; date: string }
  | { status: "PENDING_APPROVAL"; id: string; approvalId: string; threshold: string };

const PAID = "This sheet has had a payment, so it cannot be reversed as a whole. Correct it with an adjustment in a later month.";
const OWN = "This sheet contains your own salary, so another user must reverse it (S10b)";

async function loadPosted(db: Tx | typeof prisma, sheetId: string) {
  const s = await db.salarySheet.findUnique({ where: { id: sheetId }, include: { journalEntry: { select: { id: true, totalDebit: true } }, reversal: { select: { reversalNo: true } } } });
  if (!s) throw notFound("Salary sheet");
  if (s.reversal) throw rule(`${s.sheetNo} is already reversed by ${s.reversal.reversalNo}`, { code: "ALREADY_REVERSED" });
  if (s.status !== "POSTED" || !s.journalEntry) throw rule(`Only a posted salary sheet can be reversed; ${s.sheetNo} is ${s.status.toLowerCase()}`, { code: "NOT_POSTED" });
  if (await db.salaryPayment.count({ where: { sheetLine: { sheetId } } })) throw rule(PAID, { code: "SHEET_PAID" }); // P3 / C2
  return { ...s, journalEntry: s.journalEntry, total: dec(s.journalEntry.totalDebit.toString()) };
}

async function onSheet(db: Tx | typeof prisma, userId: string, sheetId: string) {
  const emp = await employeeOfUser(db, userId);
  return !!emp && (await db.salarySheetLine.count({ where: { sheetId, employeeId: emp } })) > 0;
}

/** Reverse directly (≤ threshold) or ask for the independent approval (> threshold). */
export async function reverseSheet(actor: AuthContext, sheetId: string, raw: unknown, meta: Meta): Promise<SheetReverseResult> {
  const v = parseInput(sheetReverseSchema, raw);
  return auditSalaryRefusal(actor, { action: "REVERSE_REFUSED", entity: SALARY_SHEET_ENTITY, entityId: sheetId, details: { reason: v.reason } }, meta, async () => {
    if (!can(actor, "salary", "APPROVE")) throw forbidden("Reversing a salary sheet needs the salary approve permission");
    const s = await loadPosted(prisma, sheetId);
    const pending = await prisma.approvalRequest.findFirst({ where: { type: "SALARY_SHEET_REVERSAL", entity: SALARY_SHEET_REVERSAL_ENTITY, entityId: sheetId, status: "PENDING" } });
    if (pending) throw rule(`A reversal of ${s.sheetNo} is already waiting for approval`, { code: "REVERSAL_PENDING" });
    const threshold = await approvalThreshold(prisma);
    if (reversalNeedsApproval(s.total, threshold)) {
      const label = monthLabel(dbDateToISO(s.month));
      const r = await requestApproval(actor, {
        type: "SALARY_SHEET_REVERSAL", entity: SALARY_SHEET_REVERSAL_ENTITY, entityId: sheetId,
        reason: `Reverse salary sheet ${s.sheetNo} — ${label}`,
        payload: { sheetNo: s.sheetNo, month: dbDateToISO(s.month).slice(0, 7), reason: v.reason },
      }, meta);
      await audit(prisma, {
        userId: actor.user.id, action: "REVERSE_REQUESTED", entity: SALARY_SHEET_ENTITY, entityId: sheetId,
        after: { sheetNo: s.sheetNo, reason: v.reason, approvalId: r.id, threshold: moneyStr(threshold), authorization: await salaryAuthorizationEvidence(prisma, actor.user.id) },
        ...meta,
      });
      return { status: "PENDING_APPROVAL" as const, id: sheetId, approvalId: r.id, threshold: moneyStr(threshold) };
    }
    // OD-1 covers the direct reversal and the approval of a request (decideSheetReversal); asking for one stays open.
    if (await onSheet(prisma, actor.user.id, sheetId)) throw forbidden(OWN);
    if (s.approvedById === actor.user.id) throw forbidden(`Your approval posted ${s.sheetNo}, so another user must reverse it (P1)`);
    return salaryTx(actor, async (tx) => ({ status: "REVERSED" as const, id: sheetId, ...(await applySheetReversal(tx, actor, sheetId, { reason: v.reason, approvalRequestId: null }, meta)) }));
  });
}

/** Write the reversal document, its mirror journal and REVERSED, re-checking every rule under the sheet lock. */
async function applySheetReversal(tx: Tx, actor: AuthContext, sheetId: string, opts: { reason: string; approvalRequestId: string | null }, meta: Meta) {
  await tx.$queryRaw`SELECT "id" FROM "salary_sheets" WHERE "id" = ${sheetId} FOR UPDATE`;
  const s = await loadPosted(tx, sheetId);
  if (await onSheet(tx, actor.user.id, sheetId)) throw forbidden(OWN);
  const threshold = await approvalThreshold(tx);
  if (!opts.approvalRequestId) {
    if (reversalNeedsApproval(s.total, threshold)) throw new AppError("BUSINESS_RULE", "Reversing this salary sheet needs an independent approval", { code: "APPROVAL_REQUIRED" });
    if (s.approvedById === actor.user.id) throw forbidden(`Your approval posted ${s.sheetNo}, so another user must reverse it (P1)`);
  }
  const date = await reversalDate(tx, dbDateToISO(s.periodEnd)); // D8: the original date while its period is open
  const reversalNo = await nextDocNumber(tx, "SALARY_SHEET_REVERSAL", date);
  const rev = await reverseJournal(tx, s.journalEntry.id, { date, reason: `salary sheet ${s.sheetNo} reversed by ${reversalNo}`, userId: actor.user.id, approvalRequestId: opts.approvalRequestId });
  const row = await tx.salarySheetReversal.create({
    data: { reversalNo, sheetId, reason: opts.reason, date: isoToDbDate(date), approvalId: opts.approvalRequestId, createdById: actor.user.id, journalEntryId: rev.id },
  });
  await tx.salarySheet.update({ where: { id: sheetId }, data: { status: "REVERSED" } });
  await audit(tx, {
    userId: actor.user.id, action: "REVERSE", entity: SALARY_SHEET_ENTITY, entityId: sheetId,
    after: {
      sheetNo: s.sheetNo, reversalId: row.id, reversalNo, date, reason: opts.reason, reversalEntryNo: rev.entryNo,
      path: opts.approvalRequestId ? "request" : "direct", approvalRequestId: opts.approvalRequestId, originalPosterId: s.approvedById,
      authorization: await salaryAuthorizationEvidence(tx, actor.user.id),
    },
    ...meta,
  });
  return { reversalId: row.id, reversalNo, date };
}

/** The Approvals decision for a sheet reversal request: approve = reverse in the same transaction, or reject. */
export async function decideSheetReversal(actor: AuthContext, approvalId: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  const req = await prisma.approvalRequest.findUnique({ where: { id: approvalId }, select: { entityId: true } });
  if (!req) throw notFound("Approval request");
  return auditSalaryRefusal(actor, { action: "REVERSE_REFUSED", entity: SALARY_SHEET_ENTITY, entityId: req.entityId, details: { approvalId, decision } }, meta, () => salaryTx(actor, async (tx) => {
    const updated = await decideApprovalIn(tx, actor, approvalId, decision, note ?? undefined, meta);
    if (updated.type !== "SALARY_SHEET_REVERSAL" || updated.entity !== SALARY_SHEET_REVERSAL_ENTITY) throw new AppError("INTERNAL", "Not a salary sheet reversal request");
    if (decision === "APPROVED") {
      if (await onSheet(tx, actor.user.id, updated.entityId)) throw forbidden("This sheet contains your own salary, so another user must approve its reversal (S10b)"); // OD-1
      const payload = (updated.payload ?? {}) as { reason?: string };
      await applySheetReversal(tx, actor, updated.entityId, { reason: payload.reason || updated.reason, approvalRequestId: updated.id }, meta);
    } else {
      await audit(tx, { userId: actor.user.id, action: "REVERSE_REJECTED", entity: SALARY_SHEET_ENTITY, entityId: updated.entityId, after: { approvalId: updated.id, note, authorization: await salaryAuthorizationEvidence(tx, actor.user.id) }, ...meta });
    }
    return updated;
  }));
}
