import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createRep, listReps } from "@/server/modules/sr/service";

const q = listQuery.extend({ status: z.string().optional(), type: z.string().optional() });

export const GET = handler({ permission: ["sr", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listReps(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["sr", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) => createRep(auth, body, meta));
