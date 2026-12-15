import { z } from "zod";
import { handler } from "@/server/http/handler";
import { submitAdjustment } from "@/server/modules/stock/service";

export const POST = handler({ permission: ["stock", "CREATE"], body: z.unknown() }, async ({ auth, params, body, meta }) => submitAdjustment(auth, params.id, meta, body));
