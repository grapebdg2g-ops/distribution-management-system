import "server-only";
import { prisma } from "../../db";
import { notFound } from "../../errors";
import type { AuthContext } from "../../auth/session";
import { decideApproval } from "./service";
import { decideAdjustment } from "../stock/service";
import { decideImport } from "../imports/service";
import { decideSaleApproval } from "../sales/service";
import { decideReversal, REVERSIBLE_ENTITIES } from "../accounting/reversals";
import { decideJournalVoucher } from "../accounting/vouchers";
import { decideClose, decideUnlock } from "../accounting/period";
import { decideFieldCollectionReversal, FIELD_COLLECTION_ENTITY } from "../sr/field-collections";
import { decideDepositReversal, DEPOSIT_ENTITY } from "../sr/deposits";
import { ADJUSTMENT_ENTITIES, decideAdjustment as decideSrAdjustment, decideAdjustmentReversal } from "../sr/adjustments";
import { COMMISSION_STATEMENT_ENTITY, decideStatement } from "../sr/commission";
import { COMMISSION_PAYMENT_ENTITY, decideCommissionPaymentReversal } from "../sr/commission-reversals";
import { decideSalarySheet } from "../salary/sheets";
import { decideSheetReversal } from "../salary/reversals";
import { decidePaymentReversal } from "../salary/payment-reversals";
import { SALARY_PAYMENT_ENTITY, SALARY_SHEET_ENTITY, SALARY_SHEET_REVERSAL_ENTITY } from "../salary/shared";

type Meta = { ip?: string | null; requestId?: string | null };

/**
 * One entry point for the Approvals screen. Stock adjustments and opening-balance imports post on approval, so their decision
 * goes through their own module (decision + posting in one transaction); other types only record
 * the decision and the requester then posts the document.
 */
export async function decide(actor: AuthContext, id: string, decision: "APPROVED" | "REJECTED", note: string | null | undefined, meta: Meta) {
  const r = await prisma.approvalRequest.findUnique({ where: { id }, select: { type: true, entity: true, entityId: true } });
  if (!r) throw notFound("Approval request");
  if (r.type === "STOCK_ADJUSTMENT" && r.entity === "StockAdjustment") return decideAdjustment(actor, r.entityId, decision, note, meta);
  if (r.type === "OPENING_BALANCE_IMPORT" && r.entity === "ImportJob") return decideImport(actor, r.entityId, decision, note, meta);
  // Step 9 (D13): unlock and close are applied in the approval's transaction.
  if (r.type === "PERIOD_UNLOCK") return decideUnlock(actor, id, decision, note, meta);
  if (r.type === "YEAR_END_CLOSE") return decideClose(actor, id, decision, note, meta);
  if (r.type === "JOURNAL_VOUCHER" && r.entity === "Voucher") return decideJournalVoucher(actor, id, decision, note, meta);
  if (r.type === "REVERSAL" && REVERSIBLE_ENTITIES.has(r.entity)) return decideReversal(actor, id, decision, note, meta);
  if (r.entity === "Sale") return decideSaleApproval(actor, id, decision, note, meta);
  // Phase 5 Step 3: SR/DSR cash documents post (or reverse) in the approval's transaction.
  if (r.type === "FIELD_COLLECTION_REVERSAL" && r.entity === FIELD_COLLECTION_ENTITY) return decideFieldCollectionReversal(actor, id, decision, note, meta);
  if (r.type === "SR_DEPOSIT_REVERSAL" && r.entity === DEPOSIT_ENTITY) return decideDepositReversal(actor, id, decision, note, meta);
  if ((r.type === "SR_WRITE_OFF_REVERSAL" || r.type === "COMMISSION_OFFSET_REVERSAL") && ADJUSTMENT_ENTITIES[r.entity]) return decideAdjustmentReversal(actor, id, decision, note, meta);
  if ((r.type === "SR_SHORTAGE_WRITE_OFF" || r.type === "COMMISSION_OFFSET") && ADJUSTMENT_ENTITIES[r.entity]) return decideSrAdjustment(actor, id, decision, note, meta);
  // Phase 5 Step 4: a commission statement posts (or returns to draft) in the approval's transaction.
  if (r.type === "COMMISSION_STATEMENT" && r.entity === COMMISSION_STATEMENT_ENTITY) return decideStatement(actor, id, decision, note, meta);
  // Phase 5 Step 10a: a commission payment reversal is recorded by the approver in the approval's transaction.
  if (r.type === "COMMISSION_PAYMENT_REVERSAL" && r.entity === COMMISSION_PAYMENT_ENTITY) return decideCommissionPaymentReversal(actor, id, decision, note, meta);
  // Phase 5 Step 6c: a salary sheet posts (or returns to draft), and a sheet reversal is applied, in the approval's transaction.
  if (r.type === "SALARY_SHEET" && r.entity === SALARY_SHEET_ENTITY) return decideSalarySheet(actor, id, decision, note, meta);
  if (r.type === "SALARY_SHEET_REVERSAL" && r.entity === SALARY_SHEET_REVERSAL_ENTITY) return decideSheetReversal(actor, id, decision, note, meta);
  // Phase 5 Step 6d: a salary payment reversal is recorded by the approver in the approval's transaction.
  if (r.type === "SALARY_PAYMENT_REVERSAL" && r.entity === SALARY_PAYMENT_ENTITY) return decidePaymentReversal(actor, id, decision, note, meta);
  return decideApproval(actor, id, decision, note ?? undefined, meta);
}
