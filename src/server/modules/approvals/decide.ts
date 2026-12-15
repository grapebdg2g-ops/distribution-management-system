import "server-only";
import { prisma } from "../../db";
import { notFound } from "../../errors";
import type { AuthContext } from "../../auth/session";
import { decideApproval } from "./service";
import { decideAdjustment } from "../stock/service";
import { decideImport } from "../imports/service";
import { decideSaleApproval } from "../sales/service";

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
  if (r.entity === "Sale") return decideSaleApproval(actor, id, decision, note, meta);
  return decideApproval(actor, id, decision, note ?? undefined, meta);
}
