import { handler } from "@/server/http/handler";
import { setMoneyAccountActive } from "@/server/modules/accounting/money-accounts";

export const POST = handler({ permission: ["accounting", "EDIT"] }, async ({ auth, params, meta }) => setMoneyAccountActive(auth, params.id, false, meta));
