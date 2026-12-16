import { z } from "zod";
import { handler, paged } from "@/server/http/handler";
import { saleListQuery } from "@/server/http/sales-query";
import { createSale, listSales } from "@/server/modules/sales/service";

export const GET = handler({ permission: ["sales", "VIEW"], query: saleListQuery }, async ({ query }) => {
  const { rows, total } = await listSales(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["sales", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createSale(auth, body, meta));
