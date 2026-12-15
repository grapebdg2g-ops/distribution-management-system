import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createPurchase, listPurchases } from "@/server/modules/purchases/service";

const q = listQuery.extend({ supplierId: z.string().optional(), status: z.string().optional(), paymentStatus: z.string().optional(), from: z.string().optional(), to: z.string().optional() });

export const GET = handler({ permission: ["purchases", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listPurchases(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["purchases", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createPurchase(auth, body, meta));
