import { handler } from "@/server/http/handler";
import { csvResponse } from "@/server/http/csv";
import { reportFile } from "@/server/http/report-file";
import { reportStamp } from "@/server/reports/stamp";
import { can } from "@/server/auth/session";
import { forbidden, notFound } from "@/server/errors";
import { exportSalaryReport, isSalaryReport, runSalaryReport } from "@/server/modules/salary/reports";
import { salaryReportQuerySchema } from "@/lib/validation/salary";

/** Salary reports (Step 6e, parent §9.1): salary:VIEW; files also salary:EXPORT and audited (§9.2). */
export const GET = handler({ permission: ["salary", "VIEW"], query: salaryReportQuerySchema }, async ({ auth, params, query, meta }) => {
  if (!isSalaryReport(params.report)) throw notFound("Report");
  if (query.format !== "json") {
    if (!can(auth, "salary", "EXPORT")) throw forbidden("You do not have permission to export salary reports");
    const { fileName, rows, table } = await exportSalaryReport(auth, params.report, query, query.format, meta);
    return query.format === "csv" ? csvResponse(fileName, rows) : reportFile(table, await reportStamp(auth), query.format);
  }
  return runSalaryReport(params.report, query);
});
