import { z } from "zod";
import { handler } from "@/server/http/handler";
import { listPendingLines } from "@/server/modules/sales/orders";

const q = z.object({ search: z.string().max(100).optional(), customerId: z.string().max(40).optional(), productId: z.string().max(40).optional() });

export const GET = handler({ permission: ["orders", "VIEW"], query: q }, async ({ query }) => listPendingLines(query));
