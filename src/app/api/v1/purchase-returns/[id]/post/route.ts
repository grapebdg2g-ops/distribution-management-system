import { z } from "zod";
import { handler } from "@/server/http/handler";
import { postPurchaseReturn } from "@/server/modules/purchases/returns";

export const POST = handler({ permission: ["purchases", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => postPurchaseReturn(auth, params.id, meta, body));
