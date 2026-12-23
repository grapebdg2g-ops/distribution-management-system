import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createArea, listAreas } from "@/server/modules/sr/areas";

const q = listQuery.extend({ status: z.string().max(10).optional() });

/** Managed areas (P5-Q3): listed with sr:VIEW, changed with sr:EDIT (B1). */
export const GET = handler({ permission: ["sr", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listAreas(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["sr", "EDIT"], body: z.unknown() }, async ({ auth, body, meta }) => createArea(auth, body, meta));
