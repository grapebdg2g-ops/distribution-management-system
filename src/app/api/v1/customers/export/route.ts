import { z } from "zod";
import { handler, listQuery } from "@/server/http/handler";
import { auditExport, exportFilters } from "@/server/reports/export-audit";
import { allCustomers } from "@/server/modules/customers/service";
import { csvResponse } from "@/server/http/csv";

const q = listQuery.extend({ status: z.string().optional(), type: z.string().optional(), area: z.string().max(100).optional(), areaId: z.string().max(40).optional(), repId: z.string().max(40).optional() });

export const GET = handler({ permission: ["customers", "EXPORT"], query: q }, async ({ auth, query, meta }) => {
  const rows = await allCustomers(query);
  await auditExport(auth, "customers", "csv", exportFilters(query), rows.length, meta);
  return csvResponse("customers.csv", [
    ["Code", "Name", "Business", "Mobile", "Email", "Area", "Type", "Price tier", "Credit limit", "Balance", "Status"],
    ...rows.map((c) => [c.code, c.name, c.businessName ?? "", c.mobile, c.email ?? "", c.area ?? "", c.type, c.defaultTier, c.creditLimit.toString(), c.balance, c.status]),
  ]);
});
