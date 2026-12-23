import { z } from "zod";
import { handler } from "@/server/http/handler";
import { reverseCommissionPayment } from "@/server/modules/sr/commission-reversals";

/**
 * OD-36: sr:APPROVE and accounting:APPROVE (the second checked in the service) and a reason. Up to the approval limit at
 * once, never by the payment's recorder; above it a COMMISSION_PAYMENT_REVERSAL request (OD-38; DB-checked).
 */
export const POST = handler({ permission: ["sr", "APPROVE"], body: z.unknown(), idempotent: true },
  async ({ auth, params, body, meta }) => reverseCommissionPayment(auth, params.id, body, meta));
