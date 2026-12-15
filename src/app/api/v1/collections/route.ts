import { z } from "zod";
import { handler, paged } from "@/server/http/handler";
import { collectionListQuery } from "@/server/http/sales-query";
import { createCollection, listCollections } from "@/server/modules/sales/collections";

export const GET = handler({ permission: ["sales", "VIEW"], query: collectionListQuery }, async ({ query }) => {
  const { rows, total } = await listCollections(query);
  return paged(rows, total, query);
});

/** Recording money received needs sales:POST (plan §5). */
export const POST = handler({ permission: ["sales", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => createCollection(auth, body, meta));
