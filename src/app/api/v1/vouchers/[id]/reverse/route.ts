import { z } from "zod";
import { handler } from "@/server/http/handler";
import { reverseDocument } from "@/server/modules/accounting/reversals";

export const POST = handler({ permission: ["accounting", "APPROVE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => reverseDocument(auth, "Voucher", params.id, body, meta));
