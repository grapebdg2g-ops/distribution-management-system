import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { listAuditLogs } from "@/server/modules/audit/queries";

const q = listQuery.extend({ entity: z.string().optional(), action: z.string().optional(), userId: z.string().optional(), from: z.string().optional(), to: z.string().optional() });

export const GET = handler({ permission: ["audit", "VIEW"], query: q }, async ({ auth, query }) => {
  const { rows, total } = await listAuditLogs(auth, query);
  return paged(rows, total, query);
});
