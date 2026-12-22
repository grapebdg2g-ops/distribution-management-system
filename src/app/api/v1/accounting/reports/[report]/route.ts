import { z } from "zod";
import { handler } from "@/server/http/handler";
import { csvResponse } from "@/server/http/csv";
import { reportFile } from "@/server/http/report-file";
import { reportStamp } from "@/server/reports/stamp";
import { notFound } from "@/server/errors";
import { assertReportAccess, isReport, exportStatement, runReport } from "@/server/modules/accounting/reports";

const q = z.object({
  asOf: z.string().max(10).optional(), from: z.string().max(10).optional(), to: z.string().max(10).optional(),
  accountId: z.string().max(40).optional(), moneyAccountId: z.string().max(40).optional(), supplierId: z.string().max(40).optional(),
  format: z.enum(["json", "csv", "xlsx", "pdf"]).default("json"),
});

/** Financial statements (plan §M8): reports:VIEW (+ accounting:VIEW for ledgers); files need reports:EXPORT and are audited. */
export const GET = handler({ query: q }, async ({ auth, params, query, meta }) => {
  if (!isReport(params.report)) throw notFound("Report");
  const { format, ...p } = query;
  assertReportAccess(auth, params.report, format !== "json");
  if (format !== "json") {
    const { name, rows, table } = await exportStatement(auth, params.report, p, format, meta);
    return format === "csv" ? csvResponse(name, rows) : reportFile(table, await reportStamp(auth), format);
  }
  return runReport(params.report, p, auth);
});
