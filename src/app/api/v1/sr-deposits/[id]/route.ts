import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { getDeposit } from "@/server/modules/sr/deposits";

export const GET = handler({ permission: ["sr", "VIEW"], selfService: true }, async ({ auth, params }) => getDeposit(params.id, scopeOf(auth)));
