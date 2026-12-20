import { z } from "zod";
import { handler } from "@/server/http/handler";
import { updateStructure } from "@/server/modules/salary/structures";

/** A structure may be corrected only while no submitted or posted sheet line uses it (Q2; DB-checked). */
export const PATCH = handler({ permission: ["salary", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => updateStructure(auth, params.id, body, meta));
