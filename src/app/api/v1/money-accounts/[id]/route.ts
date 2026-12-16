import { z } from "zod";
import { handler } from "@/server/http/handler";
import { updateMoneyAccount } from "@/server/modules/accounting/money-accounts";

export const PATCH = handler({ permission: ["accounting", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateMoneyAccount(auth, params.id, body, meta));
