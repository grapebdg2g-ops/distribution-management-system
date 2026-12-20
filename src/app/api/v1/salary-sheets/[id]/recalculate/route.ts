import { z } from "zod";
import { handler } from "@/server/http/handler";
import { recalculateSheet } from "@/server/modules/salary/sheets";

/** Without {confirm:true} returns the preview; with it, applies the changes. The recalculator becomes a maker (OD-2). */
export const POST = handler({ permission: ["salary", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => recalculateSheet(auth, params.id, body, meta));
