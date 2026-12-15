import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { listApprovals } from "@/server/modules/approvals/service";

const q = listQuery.extend({ status: z.string().optional(), type: z.string().optional() });

export const GET = handler({ permission: ["approvals", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listApprovals(query);
  return paged(rows, total, query);
});
