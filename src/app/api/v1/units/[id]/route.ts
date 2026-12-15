import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deleteUnit, updateUnit } from "@/server/modules/catalog/service";

export const PATCH = handler({ permission: ["products", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateUnit(auth, params.id, body, meta));

export const DELETE = handler({ permission: ["products", "DELETE"] }, async ({ auth, params, meta }) => deleteUnit(auth, params.id, meta));
