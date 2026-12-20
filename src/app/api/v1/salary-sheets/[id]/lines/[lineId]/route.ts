import { z } from "zod";
import { handler } from "@/server/http/handler";
import { editLine } from "@/server/modules/salary/sheets";

/** One-time allowances and deductions on a draft line; the editor is recorded as a maker (S7, DB-checked). */
export const PATCH = handler({ permission: ["salary", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => editLine(auth, params.id, params.lineId, body, meta));
