import { z } from "zod";
import { handler } from "@/server/http/handler";
import { csvResponse } from "@/server/http/csv";
import { listPendingLines } from "@/server/modules/sales/orders";
import { formatDate } from "@/lib/dates";

const q = z.object({ search: z.string().max(100).optional() });

export const GET = handler({ permission: ["orders", "EXPORT"], query: q }, async ({ query }) => {
  const rows = await listPendingLines(query);
  return csvResponse("pending-order-quantities.csv", [
    ["Order", "Order date", "Delivery date", "Customer", "Product code", "Product", "Ordered", "Invoiced", "Pending", "In stock", "All open orders"],
    ...rows.map((r) => [r.order.orderNo, formatDate(r.order.date), r.order.deliveryDate ? formatDate(r.order.deliveryDate) : "", r.order.customer.name, r.product.code, r.product.name, r.ordered, r.invoiced, r.pending, r.stock, r.pendingAllOrders]),
  ]);
});
