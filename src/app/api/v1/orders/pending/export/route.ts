import { z } from "zod";
import { handler } from "@/server/http/handler";
import { auditExport } from "@/server/reports/export-audit";
import { csvResponse } from "@/server/http/csv";
import { listPendingLines } from "@/server/modules/sales/orders";
import { formatDate } from "@/lib/dates";

const q = z.object({ search: z.string().max(100).optional() });

export const GET = handler({ permission: ["orders", "EXPORT"], query: q }, async ({ auth, query, meta }) => {
  const rows = await listPendingLines(query);
  await auditExport(auth, "pending-orders", "csv", query, rows.length, meta);
  return csvResponse("pending-order-quantities.csv", [
    ["Order", "Order date", "Delivery date", "Customer", "Product code", "Product", "Ordered", "Invoiced", "Pending", "In stock", "All open orders"],
    ...rows.map((r) => [r.order.orderNo, formatDate(r.order.date), r.order.deliveryDate ? formatDate(r.order.deliveryDate) : "", r.order.customer.name, r.product.code, r.product.name, r.ordered, r.invoiced, r.pending, r.stock, r.pendingAllOrders]),
  ]);
});
