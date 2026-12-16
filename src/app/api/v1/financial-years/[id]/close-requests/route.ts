import { z } from "zod";
import { handler } from "@/server/http/handler";
import { requestClose } from "@/server/modules/accounting/period";

/** Step 9 (D13, C6): an Admin / Super Admin asks; another Admin / Super Admin approves in Approvals. */
export const POST = handler({ permission: ["accounting", "APPROVE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => requestClose(auth, params.id, body, meta));
