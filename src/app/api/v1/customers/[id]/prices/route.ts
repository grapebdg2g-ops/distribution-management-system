import { z } from "zod";
import { handler } from "@/server/http/handler";
import { listSpecialPrices, setSpecialPrice } from "@/server/modules/customers/service";

export const GET = handler({ permission: ["customers", "VIEW"] }, async ({ params }) => listSpecialPrices(params.id));

export const POST = handler({ permission: ["customers", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => setSpecialPrice(auth, params.id, body, meta));
