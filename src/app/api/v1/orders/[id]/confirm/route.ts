import { handler } from "@/server/http/handler";
import { confirmOrder } from "@/server/modules/sales/orders";

export const POST = handler({ permission: ["orders", "POST"], idempotent: true }, async ({ auth, params, meta }) => confirmOrder(auth, params.id, meta));
