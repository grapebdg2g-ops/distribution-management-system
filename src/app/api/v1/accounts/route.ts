import { z } from "zod";
import { handler } from "@/server/http/handler";
import { accountTree, createAccount } from "@/server/modules/accounting/coa";
import { isoDate } from "@/lib/validation/common";

/** Chart of Accounts with derived balances (Phase 4, M1). */
export const GET = handler({ permission: ["accounting", "VIEW"], query: z.object({ asOf: isoDate.optional() }) }, async ({ query }) => accountTree(undefined, query.asOf));

export const POST = handler({ permission: ["accounting", "EDIT"], body: z.unknown() }, async ({ auth, body, meta }) => createAccount(auth, body, meta));
