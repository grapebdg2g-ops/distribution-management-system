import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createFieldCollection, listFieldCollections } from "@/server/modules/sr/field-collections";

const q = listQuery.extend({
  status: z.enum(["PENDING", "POSTED", "CANCELLED", "REVERSED"]).optional(),
  repId: z.string().max(40).optional(), customerId: z.string().max(40).optional(),
  from: z.string().max(10).optional(), to: z.string().max(10).optional(),
});

/** Field collections (Phase 5 M2). Self-service accounts see their own rep's entries and the entries they made. */
export const GET = handler({ permission: ["sr", "VIEW"], query: q, selfService: true }, async ({ auth, query }) => {
  const { rows, total, pending } = await listFieldCollections(query, auth);
  return { ...paged(rows, total, query), pending };
});

/** Entry (B3, C2): field_collections:CREATE; a Sales Representative only for own assigned customers (service + database). */
export const POST = handler({ permission: ["field_collections", "CREATE"], body: z.unknown(), idempotent: true, selfService: true },
  async ({ auth, body, meta }) => createFieldCollection(auth, body, meta));
