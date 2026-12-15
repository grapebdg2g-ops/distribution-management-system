import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deleteCategory, updateCategory } from "@/server/modules/catalog/service";

export const PATCH = handler({ permission: ["products", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateCategory(auth, params.id, body, meta));

export const DELETE = handler({ permission: ["products", "DELETE"] }, async ({ auth, params, meta }) => deleteCategory(auth, params.id, meta));
