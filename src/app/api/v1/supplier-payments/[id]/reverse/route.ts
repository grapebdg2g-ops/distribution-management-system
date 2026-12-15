import { z } from "zod";
import { handler } from "@/server/http/handler";
import { reverseSupplierPayment } from "@/server/modules/purchases/service";

export const POST = handler({ permission: ["purchases", "APPROVE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => reverseSupplierPayment(auth, params.id, body, meta));
