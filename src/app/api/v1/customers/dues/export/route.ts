import { z } from "zod";
import { handler } from "@/server/http/handler";
import { auditExport } from "@/server/reports/export-audit";
import { dueList } from "@/server/modules/customers/service";
import { csvResponse } from "@/server/http/csv";
import { formatDate } from "@/lib/dates";

const q = z.object({ asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), search: z.string().max(100).optional(), area: z.string().max(100).optional(), salesRepId: z.string().max(40).optional() });

export const GET = handler({ permission: ["customers", "EXPORT"], query: q }, async ({ auth, query, meta }) => {
  const d = await dueList(query);
  await auditExport(auth, "customer-dues", "csv", { ...query, asOf: d.asOf }, d.rows.length, meta);
  return csvResponse(`customer-dues-${d.asOf}.csv`, [
    ["As of", formatDate(d.asOf)],
    [],
    ["Code", "Customer", "Area", "Mobile", "0-30 days", "31-60 days", "61-90 days", "90+ days", "Opening / other", "Advance", "Balance"],
    ...d.rows.map((r) => [r.code, r.name, r.area ?? "", r.mobile, r.d0_30, r.d31_60, r.d61_90, r.d90p, r.other, r.advance, r.balance]),
    ["", "Total", "", "", d.totals.d0_30, d.totals.d31_60, d.totals.d61_90, d.totals.d90p, d.totals.other, d.totals.advance, d.totals.balance],
  ]);
});
