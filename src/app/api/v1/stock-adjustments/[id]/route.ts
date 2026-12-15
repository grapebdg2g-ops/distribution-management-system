import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deleteAdjustment, getAdjustment, updateAdjustment } from "@/server/modules/stock/service";

export const GET = handler({ permission: ["stock", "VIEW"] }, async ({ params }) => getAdjustment(params.id));

export const PATCH = handler({ permission: ["stock", "CREATE"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateAdjustment(auth, params.id, body, meta));

export const DELETE = handler({ permission: ["stock", "CREATE"] }, async ({ auth, params, meta }) => deleteAdjustment(auth, params.id, meta));
