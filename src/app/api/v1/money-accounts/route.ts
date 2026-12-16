import { z } from "zod";
import { handler } from "@/server/http/handler";
import { createMoneyAccount, listMoneyAccounts } from "@/server/modules/accounting/money-accounts";

export const GET = handler({ permission: ["accounting", "VIEW"] }, async () => listMoneyAccounts());

export const POST = handler({ permission: ["accounting", "EDIT"], body: z.unknown() }, async ({ auth, body, meta }) => createMoneyAccount(auth, body, meta));
