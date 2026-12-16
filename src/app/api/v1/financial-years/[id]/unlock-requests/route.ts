import { z } from "zod";
import { handler } from "@/server/http/handler";
import { requestUnlock } from "@/server/modules/accounting/period";

/** Step 9 (D13): an Admin / Super Admin asks; another Admin / Super Admin approves in Approvals. */
export const POST = handler({ permission: ["accounting", "APPROVE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => requestUnlock(auth, params.id, body, meta));
