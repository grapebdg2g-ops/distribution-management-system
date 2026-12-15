import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createPurchaseReturn, listPurchaseReturns } from "@/server/modules/purchases/returns";

const q = listQuery.extend({ supplierId: z.string().optional(), status: z.string().optional() });

export const GET = handler({ permission: ["purchases", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listPurchaseReturns(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["purchases", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createPurchaseReturn(auth, body, meta));
