import { z } from "zod";
import { handler } from "@/server/http/handler";
import { csvResponse } from "@/server/http/csv";
import { can } from "@/server/auth/session";
import { forbidden } from "@/server/errors";
import { exportEmployeesCsv } from "@/server/modules/staff/service";

const q = z.object({ search: z.string().max(100).optional(), status: z.string().max(20).optional(), kind: z.string().max(20).optional() });

/** Employee list CSV (Step 6e, SR6): staff:VIEW + staff:EXPORT; profile fields only (S13, B2); audited. */
export const GET = handler({ permission: ["staff", "EXPORT"], query: q }, async ({ auth, query, meta }) => {
  if (!can(auth, "staff", "VIEW")) throw forbidden("You do not have permission to view employees");
  const { fileName, rows } = await exportEmployeesCsv(auth, query, meta);
  return csvResponse(fileName, rows);
});
