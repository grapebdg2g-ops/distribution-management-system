import { z } from "zod";
import { reportFile } from "@/server/http/report-file";
import { reportStamp } from "@/server/reports/stamp";
import { handler } from "@/server/http/handler";
import { auditExport } from "@/server/reports/export-audit";
import { csvResponse } from "@/server/http/csv";
import { forbidden } from "@/server/errors";
import { can } from "@/server/auth/session";
import { registerCsv, registerTable } from "@/server/modules/sales/registers";
import { registerQuery } from "@/server/http/register-query";
import { formatDate, monthStartISO, todayISO } from "@/lib/dates";

/** CSV, Excel or PDF of a register. Gross profit shows costs, so it also needs reports:EXPORT. */
export const GET = handler({ permission: ["sales", "EXPORT"], query: registerQuery.extend({ format: z.enum(["csv", "xlsx", "pdf"]).default("csv") }) }, async ({ auth, query: { format, ...query }, meta }) => {
  if (query.tab === "profit" && !can(auth, "reports", "EXPORT")) throw forbidden();
  const to = query.to ?? todayISO();
  const from = query.from ?? monthStartISO(to);
  const { rows, count } = await registerCsv(query.tab, { ...query, from, to }, formatDate);
  await auditExport(auth, `${query.tab}-register`, format, { ...query, from, to }, count, meta);
  if (format !== "csv") return reportFile(await registerTable(query.tab, { ...query, from, to }, rows), await reportStamp(auth), format);
  return csvResponse(`${query.tab}-register-${from}-to-${to}.csv`, rows);
});
