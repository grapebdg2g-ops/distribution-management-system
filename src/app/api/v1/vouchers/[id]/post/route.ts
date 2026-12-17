import { z } from "zod";
import { handler } from "@/server/http/handler";
import { postVoucher } from "@/server/modules/accounting/vouchers";

/** Posts the voucher, or sends a JV above the threshold / touching 3900 for approval (D1, C1). */
export const POST = handler({ permission: ["accounting", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => postVoucher(auth, params.id, body, meta));
