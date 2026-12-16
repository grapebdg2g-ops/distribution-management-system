import { z } from "zod";
import { handler } from "@/server/http/handler";
import { submitCount } from "@/server/modules/stock/counts";

export const POST = handler({ permission: ["stock", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => submitCount(auth, params.id, body, meta));
