import { z } from "zod";
import { handler } from "@/server/http/handler";
import { postSale } from "@/server/modules/sales/service";

export const POST = handler({ permission: ["sales", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => postSale(auth, params.id, body, meta));
