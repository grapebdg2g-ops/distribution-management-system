import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { listExpenseIncome, recordExpenseIncome } from "@/server/modules/accounting/expenses";

const q = listQuery.extend({ from: z.string().optional(), to: z.string().optional(), categoryId: z.string().optional(), moneyAccountId: z.string().optional(), status: z.string().optional() });

export const GET = handler({ permission: ["accounting", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total, postedTotal } = await listExpenseIncome("EXPENSE", query);
  return { ...paged(rows, total, query), postedTotal };
});

/** Posted when saved (D5): needs accounting CREATE here and POST (checked by the service). */
export const POST = handler({ permission: ["accounting", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => recordExpenseIncome(auth, "EXPENSE", body, meta));
