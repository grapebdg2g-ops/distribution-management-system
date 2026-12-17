import { z } from "zod";
import { handler } from "@/server/http/handler";
import { linkableUsers } from "@/server/modules/sr/service";

const q = z.object({ keep: z.string().max(40).optional() });

export const GET = handler({ permission: ["sr", "EDIT"], query: q }, async ({ query }) => linkableUsers(query.keep));
