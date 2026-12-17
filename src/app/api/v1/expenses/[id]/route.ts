import { handler } from "@/server/http/handler";
import { getExpenseIncome } from "@/server/modules/accounting/expenses";

export const GET = handler({ permission: ["accounting", "VIEW"] }, async ({ params }) => getExpenseIncome("EXPENSE", params.id));
