import { handler } from "@/server/http/handler";
import { auditExport } from "@/server/reports/export-audit";
import { allReps } from "@/server/modules/sr/service";
import { csvResponse } from "@/server/http/csv";

export const GET = handler({ permission: ["sr", "EXPORT"] }, async ({ auth, meta }) => {
  const rows = await allReps();
  await auditExport(auth, "sr-dsr", "csv", {}, rows.length, meta);
  return csvResponse("sr-dsr.csv", [
    ["Code", "Name", "Type", "Mobile", "Area", "Supervisor", "Assigned customers", "Linked user", "Status"],
    ...rows.map((r) => [r.code, r.name, r.type, r.mobile, r.areaName ?? "", r.supervisorName ?? "", String(r.customers), r.user?.username ?? "", r.status]),
  ]);
});
