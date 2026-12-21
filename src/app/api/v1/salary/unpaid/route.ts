import { z } from "zod";
import { handler } from "@/server/http/handler";
import { unpaidLines } from "@/server/modules/salary/payments";

const q = z.strictObject({ month: z.string().regex(/^\d{4}-\d{2}$/).optional(), employeeId: z.string().max(40).optional() });

/** Lines of posted sheets with salary still unpaid (OD-10: on-screen list; the formal report is Step 6e). */
export const GET = handler({ permission: ["salary", "VIEW"], query: q }, async ({ query }) => unpaidLines(query));
