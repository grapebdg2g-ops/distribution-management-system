import { z } from "zod";
import { handler } from "@/server/http/handler";
import { submitSheet } from "@/server/modules/salary/sheets";

/** Submits a complete, current draft for approval; the submitter becomes a maker (OD-2, OD-3, OD-4). */
export const POST = handler({ permission: ["salary", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, params, meta }) => submitSheet(auth, params.id, meta));
