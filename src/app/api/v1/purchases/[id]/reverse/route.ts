import { z } from "zod";
import { handler } from "@/server/http/handler";
import { reversePurchase } from "@/server/modules/purchases/service";

/** Reversal undoes a posted document with an equal and opposite entry: an approver-level action. */
export const POST = handler({ permission: ["purchases", "APPROVE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => reversePurchase(auth, params.id, body, meta));
