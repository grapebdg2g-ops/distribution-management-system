import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { getCollection } from "@/server/modules/sales/collections";

export const GET = handler({ permission: ["sales", "VIEW"], selfService: true }, async ({ auth, params }) => getCollection(params.id, scopeOf(auth)));
