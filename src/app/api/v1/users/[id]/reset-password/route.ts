import { z } from "zod";
import { handler } from "@/server/http/handler";
import { resetUserPassword } from "@/server/modules/users/service";

export const POST = handler({ permission: ["users", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) =>
  resetUserPassword(auth, params.id, body as never, meta),
);
