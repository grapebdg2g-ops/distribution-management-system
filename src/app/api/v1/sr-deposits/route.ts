import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { createDeposit, listDeposits } from "@/server/modules/sr/deposits";

const q = listQuery.extend({
  status: z.enum(["POSTED", "REVERSED"]).optional(), repId: z.string().max(40).optional(),
  from: z.string().max(10).optional(), to: z.string().max(10).optional(),
});

export const GET = handler({ permission: ["sr", "VIEW"], query: q, selfService: true }, async ({ auth, query }) => {
  const { rows, total } = await listDeposits(query, scopeOf(auth));
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["sr", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createDeposit(auth, body, meta));
