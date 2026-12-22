import { handler } from "@/server/http/handler";
import { auditExport, exportFilters } from "@/server/reports/export-audit";
import { csvResponse } from "@/server/http/csv";
import { listSales } from "@/server/modules/sales/service";
import { dbDateToISO, formatDate } from "@/lib/dates";
import { saleListQuery } from "@/server/http/sales-query";

export const GET = handler({ permission: ["sales", "EXPORT"], query: saleListQuery }, async ({ auth, query, meta }) => {
  const { rows, total } = await listSales({ ...query, page: 1, pageSize: 10000 });
  await auditExport(auth, "sales-invoices", "csv", exportFilters(query), total, meta);
  return csvResponse("sales-invoices.csv", [
    ["Invoice", "Date", "Customer", "Channel", "SR/DSR", "Grand total", "Paid at sale", "Due", "Payment", "Delivery", "Status"],
    ...rows.map((s) => [s.invoiceNo, formatDate(dbDateToISO(s.date)), s.customer.name, s.channel, s.salesRep?.employee.name ?? "", s.grandTotal.toString(), s.paidAtSale.toString(), s.due ?? "", s.paymentStatus, s.deliveryStatus, s.status]),
  ]);
});
