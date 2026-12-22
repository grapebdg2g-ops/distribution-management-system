import { handler } from "@/server/http/handler";
import { csvResponse } from "@/server/http/csv";
import { can } from "@/server/auth/session";
import { forbidden, notFound } from "@/server/errors";
import { exportSalaryReportCsv, isSalaryReport, runSalaryReport } from "@/server/modules/salary/reports";
import { salaryReportQuerySchema } from "@/lib/validation/salary";

/** Salary reports (Step 6e, parent §9.1): salary:VIEW; CSV also salary:EXPORT and audited (§9.2). */
export const GET = handler({ permission: ["salary", "VIEW"], query: salaryReportQuerySchema }, async ({ auth, params, query, meta }) => {
  if (!isSalaryReport(params.report)) throw notFound("Report");
  if (query.format === "csv") {
    if (!can(auth, "salary", "EXPORT")) throw forbidden("You do not have permission to export salary reports");
    const { fileName, rows } = await exportSalaryReportCsv(auth, params.report, query, meta);
    return csvResponse(fileName, rows);
  }
  return runSalaryReport(params.report, query);
});
