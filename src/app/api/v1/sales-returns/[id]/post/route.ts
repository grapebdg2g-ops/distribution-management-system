import { z } from "zod";
import { handler } from "@/server/http/handler";
import { postSalesReturn } from "@/server/modules/sales/returns";

export const POST = handler({ permission: ["sales", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => postSalesReturn(auth, params.id, body, meta));
