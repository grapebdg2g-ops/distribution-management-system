import { handler } from "@/server/http/handler";
import { forceLogout, listSessions } from "@/server/modules/users/service";

export const GET = handler({ permission: ["users", "VIEW"] }, async ({ params }) => listSessions(params.id));
export const DELETE = handler({ permission: ["users", "EDIT"] }, async ({ auth, params, meta }) => forceLogout(auth, params.id, meta));
