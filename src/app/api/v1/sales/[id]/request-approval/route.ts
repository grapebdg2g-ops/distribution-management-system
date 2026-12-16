import { z } from "zod";
import { handler } from "@/server/http/handler";
import { requestSaleApproval } from "@/server/modules/sales/service";

/** The service checks sales:CREATE or sales:POST. */
export const POST = handler({ permission: ["sales", "VIEW"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => requestSaleApproval(auth, params.id, body, meta));
