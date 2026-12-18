import { z } from "zod";
import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { listSpecialPrices, setSpecialPrice } from "@/server/modules/customers/service";

export const GET = handler({ permission: ["customers", "VIEW"], selfService: true }, async ({ auth, params }) => listSpecialPrices(params.id, scopeOf(auth)));

export const POST = handler({ permission: ["customers", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => setSpecialPrice(auth, params.id, body, meta));
