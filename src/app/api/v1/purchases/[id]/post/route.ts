import { z } from "zod";
import { handler } from "@/server/http/handler";
import { postPurchase } from "@/server/modules/purchases/service";

export const POST = handler({ permission: ["purchases", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => postPurchase(auth, params.id, body, meta));
