import { handler } from "@/server/http/handler";
import { csvResponse } from "@/server/http/csv";
import { scopeOf } from "@/server/modules/sr/scope";
import { exportTargetsCsv } from "@/server/modules/sr/targets";
import { targetQuerySchema } from "@/lib/validation/targets";

/** T12: CSV of target achievement (sr:EXPORT, scoped, at most 24 months), audited with filters and row count (U3). */
export const GET = handler({ permission: ["sr", "EXPORT"], query: targetQuerySchema, selfService: true }, async ({ auth, query, meta }) => {
  const { fileName, rows } = await exportTargetsCsv(auth, query, scopeOf(auth), meta);
  return csvResponse(fileName, rows);
});
