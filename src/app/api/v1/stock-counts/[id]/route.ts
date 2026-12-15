import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deleteCount, getCount, updateCount } from "@/server/modules/stock/counts";

export const GET = handler({ permission: ["stock", "VIEW"] }, async ({ params }) => getCount(params.id));

/** Enter counted quantities: the counter (stock:CREATE) or a user with stock:EDIT (checked in the service). */
export const PATCH = handler({ permission: ["stock", "CREATE"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateCount(auth, params.id, body, meta));

export const DELETE = handler({ permission: ["stock", "CREATE"] }, async ({ auth, params, meta }) => deleteCount(auth, params.id, meta));
