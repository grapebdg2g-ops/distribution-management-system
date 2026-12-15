import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createAdjustment, listAdjustments } from "@/server/modules/stock/service";

const q = listQuery.extend({ status: z.string().optional(), reason: z.string().optional() });

export const GET = handler({ permission: ["stock", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listAdjustments(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["stock", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createAdjustment(auth, body, meta));
