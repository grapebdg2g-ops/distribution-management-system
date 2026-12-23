import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createEmployee, listEmployees } from "@/server/modules/staff/service";

const q = listQuery.extend({ status: z.string().max(20).optional(), kind: z.string().max(20).optional() });

/** Employee profiles (staff:VIEW): no NID and no salary in or out (S13, B2). */
export const GET = handler({ permission: ["staff", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listEmployees(query);
  return paged(rows, total, query);
});

/** New employee (staff:CREATE). Status INACTIVE needs an exit date (P2). */
export const POST = handler({ permission: ["staff", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) => createEmployee(auth, body, meta));
