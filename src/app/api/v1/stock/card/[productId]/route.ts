import { z } from "zod";
import { handler } from "@/server/http/handler";
import { productStockCard } from "@/server/modules/stock/service";

export const GET = handler({ permission: ["stock", "VIEW"], query: z.object({ from: z.string().optional(), to: z.string().optional() }) }, async ({ params, query }) =>
  productStockCard(params.productId, query.from, query.to),
);
