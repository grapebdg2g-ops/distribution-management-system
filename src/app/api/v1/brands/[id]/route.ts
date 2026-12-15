import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deleteBrand, updateBrand } from "@/server/modules/catalog/service";

export const PATCH = handler({ permission: ["products", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateBrand(auth, params.id, body, meta));

export const DELETE = handler({ permission: ["products", "DELETE"] }, async ({ auth, params, meta }) => deleteBrand(auth, params.id, meta));
