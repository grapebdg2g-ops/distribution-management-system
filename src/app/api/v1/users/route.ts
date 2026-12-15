import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { createUser, listUsers } from "@/server/modules/users/service";

const q = listQuery.extend({ status: z.string().optional(), roleId: z.string().optional() });

export const GET = handler({ permission: ["users", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listUsers(query);
  return paged(rows, total, query);
});

export const POST = handler({ permission: ["users", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) =>
  createUser(auth, body as never, meta),
);
