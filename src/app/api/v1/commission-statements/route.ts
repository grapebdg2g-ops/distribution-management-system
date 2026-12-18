import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { calculateStatement, listStatements } from "@/server/modules/sr/commission";

const q = listQuery.extend({
  status: z.enum(["DRAFT", "SUBMITTED", "POSTED"]).optional(),
  repId: z.string().max(40).optional(),
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
});

export const GET = handler({ permission: ["sr", "VIEW"], query: q, selfService: true }, async ({ auth, query }) => {
  const { rows, total } = await listStatements(query, scopeOf(auth));
  return paged(rows, total, query);
});

/** G4, G7: calculate (or recalculate a draft) after the month has ended, in month order, with sr:POST. */
export const POST = handler({ permission: ["sr", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => calculateStatement(auth, body, meta));
