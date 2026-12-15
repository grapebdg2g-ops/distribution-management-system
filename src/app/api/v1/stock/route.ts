import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { listStock } from "@/server/modules/stock/service";

const q = listQuery.extend({ categoryId: z.string().optional(), brandId: z.string().optional(), state: z.string().optional(), asOf: z.string().optional() });

export const GET = handler({ permission: ["stock", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total, totals, asOf } = await listStock(query);
  return { ...paged(rows, total, query), totals, asOf };
});
