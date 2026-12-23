import { z } from "zod";
import { handler } from "@/server/http/handler";
import { auditExport } from "@/server/reports/export-audit";
import { customerLedger } from "@/server/modules/customers/service";
import { csvResponse } from "@/server/http/csv";
import { formatDate } from "@/lib/dates";

const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

/** Customer statement as CSV. */
export const GET = handler({ permission: ["customers", "EXPORT"], query: q }, async ({ auth, params, query, meta }) => {
  const l = await customerLedger(params.id, query.from, query.to);
  await auditExport(auth, "customer-ledger", "csv", { ...query, customer: l.customer.code }, l.rows.length, meta);
  return csvResponse(`statement-${l.customer.code}.csv`, [
    ["Customer", `${l.customer.name} (${l.customer.code})`],
    ["Period", `${query.from ? formatDate(query.from) : "start"} to ${query.to ? formatDate(query.to) : "today"}`],
    [],
    ["Date", "Entry", "Description", "Debit", "Credit", "Balance"],
    ["", "", "Opening balance", "", "", l.opening],
    ...l.rows.map((r) => [formatDate(r.date), r.entryNo, r.narration, r.debit, r.credit, r.balance]),
    ["", "", "Closing balance", "", "", l.closing],
  ]);
});
