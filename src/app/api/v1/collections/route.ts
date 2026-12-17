import { z } from "zod";
import { handler, paged } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { collectionListQuery } from "@/server/http/sales-query";
import { createCollection, listCollections } from "@/server/modules/sales/collections";

export const GET = handler({ permission: ["sales", "VIEW"], query: collectionListQuery, selfService: true }, async ({ auth, query }) => {
  const { rows, total } = await listCollections(query, scopeOf(auth));
  return paged(rows, total, query);
});

/** Recording money received needs sales:POST (plan §5). */
export const POST = handler({ permission: ["sales", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createCollection(auth, body, meta));
