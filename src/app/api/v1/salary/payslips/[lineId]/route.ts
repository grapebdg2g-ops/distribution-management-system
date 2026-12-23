import { z } from "zod";
import { handler } from "@/server/http/handler";
import { fileResponse } from "@/server/http/report-file";
import { exportPayslip, getPayslip } from "@/server/modules/salary/reports";
import { payslipPdf } from "@/server/modules/salary/payslip-pdf";
import { getCompany } from "@/server/modules/settings/service";

const q = z.object({ format: z.enum(["json", "pdf"]).default("json") });

/** A payslip (S14: salary:VIEW; OD-12: lines of posted sheets with pay only), as data or as a PDF (audited). */
export const GET = handler({ permission: ["salary", "VIEW"], query: q }, async ({ auth, params, query, meta }) => {
  if (query.format === "json") return getPayslip(params.lineId);
  const slip = await exportPayslip(auth, params.lineId, meta);
  return fileResponse(await payslipPdf(slip, await getCompany()), "pdf", `payslip-${slip.employee.code}-${slip.sheet.month.slice(0, 7)}`);
});
