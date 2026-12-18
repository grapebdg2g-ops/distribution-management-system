import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createRep, listReps } from "@/server/modules/sr/service";
import { scopeOf } from "@/server/modules/sr/scope";

const q = listQuery.extend({ status: z.string().optional(), type: z.string().optional(), areaId: z.string().max(40).optional(), supervisorId: z.string().max(40).optional() });

export const GET = handler({ permission: ["sr", "VIEW"], query: q, selfService: true }, async ({ auth, query }) => {
  const { rows, total } = await listReps(query, scopeOf(auth));
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["sr", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) => createRep(auth, body, meta));
