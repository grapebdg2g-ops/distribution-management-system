import { z } from "zod";
import { handler } from "@/server/http/handler";
import { reverseDocument } from "@/server/modules/accounting/reversals";

/** D7: at or below the approval threshold reversed at once; above it, a REVERSAL approval request. */
export const POST = handler({ permission: ["accounting", "APPROVE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => reverseDocument(auth, "Expense", params.id, body, meta));
