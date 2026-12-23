import { z } from "zod";
import { handler } from "@/server/http/handler";
import { updateRule } from "@/server/modules/sr/commission";

/** G6: an unused rule may be corrected; a rule a statement used may only be ended, once, not before its last used date. */
export const PATCH = handler({ permission: ["sr", "EDIT"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => updateRule(auth, params.id, body, meta));
