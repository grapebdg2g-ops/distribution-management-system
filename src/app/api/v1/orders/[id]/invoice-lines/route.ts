import { handler } from "@/server/http/handler";
import { orderInvoiceLines } from "@/server/modules/sales/orders";

/** What is still to invoice on an order (to pre-fill an invoice). */
export const GET = handler({ permission: ["sales", "CREATE"] }, async ({ params }) => (await orderInvoiceLines(params.id)).lines);
