import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { listCommissionPayments, payCommission } from "@/server/modules/sr/commission";

const q = listQuery.extend({ repId: z.string().max(40).optional() });

export const GET = handler({ permission: ["sr", "VIEW"], query: q, selfService: true }, async ({ auth, query }) => {
  const { rows, total } = await listCommissionPayments(query, scopeOf(auth));
  return paged(rows, total, query);
});

/** G7: sr:POST; never above the rep's Commission Payable (DB-checked); overdraw policy; period lock. */
export const POST = handler({ permission: ["sr", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => payCommission(auth, body, meta));
