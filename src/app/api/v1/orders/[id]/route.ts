import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deleteOrder, getOrder, updateOrder } from "@/server/modules/sales/orders";

export const GET = handler({ permission: ["orders", "VIEW"] }, async ({ params }) => getOrder(params.id));

/** Drafts only (the service refuses otherwise). */
export const PATCH = handler({ permission: ["orders", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateOrder(auth, params.id, body, meta));

export const DELETE = handler({ permission: ["orders", "DELETE"] }, async ({ auth, params, meta }) => deleteOrder(auth, params.id, meta));
