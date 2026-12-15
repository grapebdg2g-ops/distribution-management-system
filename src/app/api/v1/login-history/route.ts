import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { listLoginHistory } from "@/server/modules/audit/queries";

const q = listQuery.extend({ success: z.string().optional(), from: z.string().optional(), to: z.string().optional() });

export const GET = handler({ permission: ["audit", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listLoginHistory(query);
  return paged(rows, total, query);
});
