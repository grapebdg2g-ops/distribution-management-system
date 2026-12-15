import { z } from "zod";
import { handler } from "@/server/http/handler";
import { cancelOrder } from "@/server/modules/sales/orders";

export const POST = handler({ permission: ["orders", "APPROVE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => cancelOrder(auth, params.id, body, meta));
