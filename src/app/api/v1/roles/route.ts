import { z } from "zod";
import { handler } from "@/server/http/handler";
import { createRole, listRoles } from "@/server/modules/roles/service";

export const GET = handler({ permission: ["roles", "VIEW"] }, async () => listRoles());
export const POST = handler({ permission: ["roles", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) => createRole(auth, body as never, meta));
