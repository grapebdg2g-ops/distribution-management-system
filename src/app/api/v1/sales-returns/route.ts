import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createSalesReturn, listSalesReturns } from "@/server/modules/sales/returns";

const q = listQuery.extend({ status: z.enum(["DRAFT", "POSTED"]).optional(), customerId: z.string().max(40).optional(), saleId: z.string().max(40).optional(), from: z.string().max(10).optional(), to: z.string().max(10).optional() });

export const GET = handler({ permission: ["sales", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listSalesReturns(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["sales", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createSalesReturn(auth, body, meta));
