import { z } from "zod";
import { handler } from "@/server/http/handler";
import { saveCategory } from "@/server/modules/accounting/expenses";

export const PATCH = handler({ permission: ["accounting", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => saveCategory(auth, "INCOME", params.id, body, meta));
