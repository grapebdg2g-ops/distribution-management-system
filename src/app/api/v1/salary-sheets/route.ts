import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { generateSheet, listSheets } from "@/server/modules/salary/sheets";

const q = listQuery.extend({ status: z.enum(["DRAFT", "SUBMITTED", "POSTED", "REVERSED"]).optional(), month: z.string().regex(/^\d{4}-\d{2}$/).optional() });

export const GET = handler({ permission: ["salary", "VIEW"], query: q }, async ({ query }) => {
  const { rows, total } = await listSheets(query);
  return paged(rows, total, query);
});

/** Generates the draft sheet for a month from the structures in force (one non-reversed sheet per month; DB-checked). */
export const POST = handler({ permission: ["salary", "CREATE"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => generateSheet(auth, body, meta));
