import { z } from "zod";
import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { deleteOrder, getOrder, updateOrder } from "@/server/modules/sales/orders";

export const GET = handler({ permission: ["orders", "VIEW"], selfService: true }, async ({ auth, params }) => getOrder(params.id, scopeOf(auth)));

/** Drafts only (the service refuses otherwise). */
export const PATCH = handler({ permission: ["orders", "EDIT"], body: z.unknown(), selfService: true }, async ({ auth, params, body, meta }) => updateOrder(auth, params.id, body, meta));

export const DELETE = handler({ permission: ["orders", "DELETE"] }, async ({ auth, params, meta }) => deleteOrder(auth, params.id, meta));
