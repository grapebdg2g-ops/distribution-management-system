import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { salaryApprovals } from "@/server/modules/salary/sheets";

const q = listQuery.extend({ status: z.enum(["PENDING", "APPROVED", "REJECTED", "CANCELLED"]).optional() });

/** Salary approval requests are listed only here, never in the general approvals lists (§7.4). */
export const GET = handler({ permission: ["salary", "VIEW"], query: q }, async ({ auth, query }) => {
  const { rows, total } = await salaryApprovals(query, auth);
  return paged(rows, total, query);
});
