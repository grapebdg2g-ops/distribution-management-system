import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { createCustomer, listCustomers } from "@/server/modules/customers/service";

const q = listQuery.extend({ status: z.string().optional(), type: z.string().optional(), area: z.string().max(100).optional(), areaId: z.string().max(40).optional(), repId: z.string().max(40).optional() });

export const GET = handler({ permission: ["customers", "VIEW"], query: q, selfService: true }, async ({ auth, query }) => {
  const { rows, total } = await listCustomers(query, scopeOf(auth));
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["customers", "CREATE"], body: z.unknown(), selfService: true }, async ({ auth, body, meta }) => createCustomer(auth, body, meta));
