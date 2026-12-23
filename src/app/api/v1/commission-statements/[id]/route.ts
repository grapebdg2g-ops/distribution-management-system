import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { getStatement } from "@/server/modules/sr/commission";

export const GET = handler({ permission: ["sr", "VIEW"], selfService: true }, async ({ auth, params }) => getStatement(params.id, scopeOf(auth)));
