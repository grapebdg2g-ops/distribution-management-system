import { handler } from "@/server/http/handler";
import { auditExport, exportFilters } from "@/server/reports/export-audit";
import { csvResponse } from "@/server/http/csv";
import { collectionListQuery } from "@/server/http/sales-query";
import { listCollections } from "@/server/modules/sales/collections";
import { dbDateToISO, formatDate } from "@/lib/dates";

export const GET = handler({ permission: ["sales", "EXPORT"], query: collectionListQuery }, async ({ auth, query, meta }) => {
  const { rows, total } = await listCollections({ ...query, page: 1, pageSize: 10000 });
  await auditExport(auth, "collections", "csv", exportFilters(query), total, meta);
  return csvResponse("collections.csv", [
    ["Receipt", "Date", "Customer", "Account", "Collected by", "Reference", "Amount", "Allocated", "Unallocated", "Invoices", "Status"],
    ...rows.map((r) => [r.receiptNo, formatDate(dbDateToISO(r.date)), r.customer.name, r.moneyAccount?.name ?? "SR/DSR Receivable (field collection)", r.collectedByRep?.employee.name ?? "", r.reference ?? "", r.amount.toString(), r.allocated, r.unallocated, r.allocations.map((a) => a.sale.invoiceNo).join(" "), r.status]),
  ]);
});
