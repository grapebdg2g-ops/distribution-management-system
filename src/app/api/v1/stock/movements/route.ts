import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { listMovements } from "@/server/modules/stock/service";

const q = listQuery.extend({ productId: z.string().optional(), type: z.string().optional(), from: z.string().optional(), to: z.string().optional() });

export const GET = handler({ permission: ["stock", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listMovements(query);
  return paged(rows, total, query);
});
