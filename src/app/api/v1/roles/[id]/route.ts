import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deleteRole, getRole, updateRole } from "@/server/modules/roles/service";

export const GET = handler({ permission: ["roles", "VIEW"] }, async ({ params }) => getRole(params.id));
export const PATCH = handler({ permission: ["roles", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateRole(auth, params.id, body as never, meta));
export const DELETE = handler({ permission: ["roles", "DELETE"] }, async ({ auth, params, meta }) => deleteRole(auth, params.id, meta));
