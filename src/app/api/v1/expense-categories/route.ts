import { z } from "zod";
import { handler } from "@/server/http/handler";
import { listCategories, saveCategory } from "@/server/modules/accounting/expenses";

export const GET = handler({ permission: ["accounting", "VIEW"] }, async () => listCategories("EXPENSE"));

export const POST = handler({ permission: ["accounting", "EDIT"], body: z.unknown() }, async ({ auth, body, meta }) => saveCategory(auth, "EXPENSE", null, body, meta));
