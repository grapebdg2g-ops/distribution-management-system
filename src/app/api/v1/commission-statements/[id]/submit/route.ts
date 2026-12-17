import { z } from "zod";
import { handler } from "@/server/http/handler";
import { submitStatement } from "@/server/modules/sr/commission";

/** G7: the submitter is the maker; another user holding sr:APPROVE and accounting:APPROVE approves it in Approvals. */
export const POST = handler({ permission: ["sr", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, params, meta }) => submitStatement(auth, params.id, meta));
