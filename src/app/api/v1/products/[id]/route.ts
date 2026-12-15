import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deleteProduct, getProduct, updateProduct } from "@/server/modules/catalog/service";

export const GET = handler({ permission: ["products", "VIEW"] }, async ({ params }) => getProduct(params.id));

export const PATCH = handler({ permission: ["products", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateProduct(auth, params.id, body, meta));

export const DELETE = handler({ permission: ["products", "DELETE"] }, async ({ auth, params, meta }) => deleteProduct(auth, params.id, meta));
