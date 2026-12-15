import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { listSupplierPayments, recordSupplierPayment } from "@/server/modules/purchases/service";

const q = listQuery.extend({ supplierId: z.string().optional(), from: z.string().optional(), to: z.string().optional() });

export const GET = handler({ permission: ["purchases", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listSupplierPayments(query);
  return paged(rows, total, query);
});

/** Payments post to the books immediately, so they need the POST right. */
export const POST = handler({ permission: ["purchases", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => recordSupplierPayment(auth, body, meta));
