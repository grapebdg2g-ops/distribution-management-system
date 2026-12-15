import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createSupplier, listSuppliers } from "@/server/modules/suppliers/service";

const q = listQuery.extend({ status: z.string().optional() });

export const GET = handler({ permission: ["suppliers", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listSuppliers(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["suppliers", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) => createSupplier(auth, body, meta));
