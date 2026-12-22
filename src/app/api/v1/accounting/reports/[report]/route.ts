import { z } from "zod";
import { handler } from "@/server/http/handler";
import { csvResponse } from "@/server/http/csv";
import { notFound } from "@/server/errors";
import { assertReportAccess, isReport, reportCsv, runReport } from "@/server/modules/accounting/reports";

const q = z.object({
  asOf: z.string().max(10).optional(), from: z.string().max(10).optional(), to: z.string().max(10).optional(),
  accountId: z.string().max(40).optional(), moneyAccountId: z.string().max(40).optional(), supplierId: z.string().max(40).optional(),
  format: z.enum(["json", "csv"]).default("json"),
});

/** Financial statements (plan §M8): reports:VIEW (+ accounting:VIEW for ledgers); CSV needs reports:EXPORT and is audited. */
export const GET = handler({ query: q }, async ({ auth, params, query, meta }) => {
  if (!isReport(params.report)) throw notFound("Report");
  const { format, ...p } = query;
  assertReportAccess(auth, params.report, format === "csv");
  if (format === "csv") {
    const { name, rows } = await reportCsv(auth, params.report, p, meta);
    return csvResponse(name, rows);
  }
  return runReport(params.report, p, auth);
});
