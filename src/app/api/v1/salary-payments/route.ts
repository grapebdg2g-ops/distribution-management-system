import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { listPayments, recordPayment } from "@/server/modules/salary/payments";

const q = listQuery.extend({
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  employeeId: z.string().max(40).optional(),
  accountId: z.string().max(40).optional(),
  status: z.enum(["PAID", "REVERSED", "PENDING"]).optional(),
});

export const GET = handler({ permission: ["salary", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listPayments(query);
  return paged(rows, total, query);
});

/** One payment on a posted sheet line: never above its unpaid net (S6), never to the recorder's own salary (S10b; DB-checked). */
export const POST = handler({ permission: ["salary", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => recordPayment(auth, body, meta));
