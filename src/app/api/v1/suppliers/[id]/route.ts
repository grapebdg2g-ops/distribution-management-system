import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deleteSupplier, getSupplier, updateSupplier } from "@/server/modules/suppliers/service";

export const GET = handler({ permission: ["suppliers", "VIEW"] }, async ({ params }) => getSupplier(params.id));

export const PATCH = handler({ permission: ["suppliers", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateSupplier(auth, params.id, body, meta));

export const DELETE = handler({ permission: ["suppliers", "DELETE"] }, async ({ auth, params, meta }) => deleteSupplier(auth, params.id, meta));
