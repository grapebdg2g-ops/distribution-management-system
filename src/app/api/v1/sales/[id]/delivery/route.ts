import { z } from "zod";
import { handler } from "@/server/http/handler";
import { setDeliveryStatus } from "@/server/modules/sales/service";

export const POST = handler({ permission: ["sales", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => setDeliveryStatus(auth, params.id, body, meta));
