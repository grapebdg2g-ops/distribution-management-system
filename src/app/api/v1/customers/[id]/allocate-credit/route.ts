import { z } from "zod";
import { handler } from "@/server/http/handler";
import { allocateCustomerCredit } from "@/server/modules/sales/collections";

/** Apply a customer's unallocated collections to open invoices (no money moves). */
export const POST = handler({ permission: ["sales", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => allocateCustomerCredit(auth, params.id, body, meta));
