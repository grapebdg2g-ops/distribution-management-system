import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createCustomer, listCustomers } from "@/server/modules/customers/service";

const q = listQuery.extend({ status: z.string().optional(), type: z.string().optional(), area: z.string().max(100).optional() });

export const GET = handler({ permission: ["customers", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listCustomers(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["customers", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) => createCustomer(auth, body, meta));
