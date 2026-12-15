import { z } from "zod";
import { handler } from "@/server/http/handler";
import { createCategory, listCategories } from "@/server/modules/catalog/service";

export const GET = handler({ permission: ["products", "VIEW"] }, async () => listCategories());

export const POST = handler({ permission: ["products", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) => createCategory(auth, body, meta));
