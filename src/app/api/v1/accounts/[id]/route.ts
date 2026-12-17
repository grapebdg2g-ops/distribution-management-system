import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deleteAccount, updateAccount } from "@/server/modules/accounting/coa";

export const PATCH = handler({ permission: ["accounting", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateAccount(auth, params.id, body, meta));

/** Only a non-system account that was never posted to (D3). */
export const DELETE = handler({ permission: ["accounting", "DELETE"] }, async ({ auth, params, meta }) => deleteAccount(auth, params.id, meta));
