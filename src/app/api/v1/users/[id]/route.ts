import { z } from "zod";
import { handler } from "@/server/http/handler";
import { getUser, updateUser } from "@/server/modules/users/service";

export const GET = handler({ permission: ["users", "VIEW"] }, async ({ params }) => getUser(params.id));

export const PATCH = handler({ permission: ["users", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) =>
  updateUser(auth, params.id, body as never, meta),
);
