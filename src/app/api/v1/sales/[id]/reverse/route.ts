import { z } from "zod";
import { handler } from "@/server/http/handler";
import { reverseSale } from "@/server/modules/sales/service";

export const POST = handler({ permission: ["sales", "APPROVE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => reverseSale(auth, params.id, body, meta));
