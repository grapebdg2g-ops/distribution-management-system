import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createVoucher, listVouchers } from "@/server/modules/accounting/vouchers";

const q = listQuery.extend({ type: z.string().optional(), status: z.string().optional(), from: z.string().optional(), to: z.string().optional() });

export const GET = handler({ permission: ["accounting", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listVouchers(query);
  return paged(rows, total, query);
});

/** Saves a draft; nothing reaches the books until it is posted. */
export const POST = handler({ permission: ["accounting", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) => createVoucher(auth, body, meta));
