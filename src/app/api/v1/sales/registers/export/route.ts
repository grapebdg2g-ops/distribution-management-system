import { handler } from "@/server/http/handler";
import { auditExport } from "@/server/reports/export-audit";
import { csvResponse } from "@/server/http/csv";
import { forbidden } from "@/server/errors";
import { can } from "@/server/auth/session";
import { registerCsv } from "@/server/modules/sales/registers";
import { registerQuery } from "@/server/http/register-query";
import { formatDate, monthStartISO, todayISO } from "@/lib/dates";

/** CSV of a register. Gross profit shows costs, so it also needs reports:EXPORT. */
export const GET = handler({ permission: ["sales", "EXPORT"], query: registerQuery }, async ({ auth, query, meta }) => {
  if (query.tab === "profit" && !can(auth, "reports", "EXPORT")) throw forbidden();
  const to = query.to ?? todayISO();
  const from = query.from ?? monthStartISO(to);
  const { rows, count } = await registerCsv(query.tab, { ...query, from, to }, formatDate);
  await auditExport(auth, `${query.tab}-register`, "csv", { ...query, from, to }, count, meta);
  return csvResponse(`${query.tab}-register-${from}-to-${to}.csv`, rows);
});
