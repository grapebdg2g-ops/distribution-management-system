import { z } from "zod";
import { handler } from "@/server/http/handler";
import { createRule, listRules } from "@/server/modules/sr/commission";

const q = z.object({ repId: z.string().max(40).optional(), repType: z.enum(["SR", "DSR"]).optional() });

/** Rates are not shown to SR / DSR self-service accounts (no selfService). */
export const GET = handler({ permission: ["sr", "VIEW"], query: q }, async ({ query }) => ({ rows: await listRules(query) }));

/** G6: rules are managed with sr:EDIT and audited; overlapping periods are refused (DB-checked too). */
export const POST = handler({ permission: ["sr", "EDIT"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createRule(auth, body, meta));
