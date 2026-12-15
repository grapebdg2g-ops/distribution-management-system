import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createProduct, listProducts } from "@/server/modules/catalog/service";

const q = listQuery.extend({ categoryId: z.string().optional(), brandId: z.string().optional(), status: z.string().optional(), lowStock: z.string().optional() });

export const GET = handler({ permission: ["products", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listProducts(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["products", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) => createProduct(auth, body, meta));
