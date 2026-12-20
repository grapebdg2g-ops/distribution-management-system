import { z } from "zod";
import { handler } from "@/server/http/handler";
import { linkableStaffUsers } from "@/server/modules/staff/service";

const q = z.object({ keep: z.string().max(40).optional() });

export const GET = handler({ permission: ["staff", "EDIT"], query: q }, async ({ query }) => linkableStaffUsers(undefined, query.keep));
