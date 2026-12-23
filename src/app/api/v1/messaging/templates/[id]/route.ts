import { z } from "zod";
import { handler } from "@/server/http/handler";
import { updateTemplate } from "@/server/modules/messaging/templates";

/** Change a template's subject, text and on / off (messaging:EDIT); placeholders are checked; audited. */
export const PATCH = handler({ permission: ["messaging", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateTemplate(auth, params.id, body, meta));
