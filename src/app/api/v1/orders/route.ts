import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createOrder, listOrders } from "@/server/modules/sales/orders";

const q = listQuery.extend({
  status: z.enum(["DRAFT", "CONFIRMED", "PARTIALLY_INVOICED", "INVOICED", "CANCELLED"]).optional(), customerId: z.string().max(40).optional(),
  from: z.string().max(10).optional(), to: z.string().max(10).optional(),
});

export const GET = handler({ permission: ["orders", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listOrders(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["orders", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createOrder(auth, body, meta));
