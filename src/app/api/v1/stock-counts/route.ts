import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createCount, listCounts } from "@/server/modules/stock/counts";

const q = listQuery.extend({ status: z.enum(["DRAFT", "POSTED"]).optional() });

export const GET = handler({ permission: ["stock", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listCounts(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["stock", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createCount(auth, body, meta));
