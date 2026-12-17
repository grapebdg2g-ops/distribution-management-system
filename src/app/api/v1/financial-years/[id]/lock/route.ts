import { z } from "zod";
import { handler } from "@/server/http/handler";
import { lockPeriod } from "@/server/modules/accounting/period";

/** Step 9 (D2, C4): move the lock date forward. accounting:APPROVE; the database checks the same. */
export const POST = handler({ permission: ["accounting", "APPROVE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => lockPeriod(auth, params.id, body, meta));
