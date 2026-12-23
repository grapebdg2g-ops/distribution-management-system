import { z } from "zod";
import { handler } from "@/server/http/handler";
import { csvResponse } from "@/server/http/csv";
import { reportQuery } from "@/server/modules/reports/filters";
import { exportReport, runReport } from "@/server/modules/reports/service";
import { reportCsvRows } from "@/server/reports/csv";
import { reportFile } from "@/server/http/report-file";

const q = reportQuery.extend({
  format: z.enum(["json", "csv", "xlsx", "pdf"]).default("json"),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(100),
});

/** A report (docs/PHASE5_STEP8_PLAN.md §5): reports:VIEW and the module's own view permission; files need reports:EXPORT and are audited. */
export const GET = handler({ permission: ["reports", "VIEW"], query: q }, async ({ auth, params, query, meta }) => {
  const { format, page, pageSize, ...filters } = query;
  if (format === "json") {
    const t = await runReport(auth, params.report, filters);
    return { ...t, rows: t.rows.slice((page - 1) * pageSize, page * pageSize), total: t.rows.length, page, pageSize };
  }
  const { table, stamp } = await exportReport(auth, params.report, filters, format, meta);
  if (format === "csv") return csvResponse(`${table.fileName}.csv`, reportCsvRows(table, stamp));
  return reportFile(table, stamp, format);
});
