import { z } from "zod";
import { handler } from "@/server/http/handler";
import { structureEmployees } from "@/server/modules/salary/structures";
import { adjustableSheets } from "@/server/modules/salary/sheets";

const q = z.object({ adjustableBefore: z.string().regex(/^\d{4}-\d{2}-01$/).optional() });

/** Pickers for the salary screens: employees (code, name, dates only; S13) and earlier posted sheets an adjustment may name. */
export const GET = handler({ permission: ["salary", "VIEW"], query: q }, async ({ query }) => ({
  employees: await structureEmployees(),
  adjustableSheets: query.adjustableBefore ? await adjustableSheets(query.adjustableBefore) : [],
}));
