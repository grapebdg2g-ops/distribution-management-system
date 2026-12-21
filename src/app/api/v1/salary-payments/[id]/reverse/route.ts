import { z } from "zod";
import { handler } from "@/server/http/handler";
import { reversePayment } from "@/server/modules/salary/payment-reversals";

/**
 * Payment reversal: at or below the approval threshold directly (never by the recorder, P5, nor the payee's login, Q3);
 * above it a SALARY_PAYMENT_REVERSAL request decided by an independent approver (Q1, OD-7; DB-checked).
 */
export const POST = handler({ permission: ["salary", "APPROVE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => reversePayment(auth, params.id, body, meta));
