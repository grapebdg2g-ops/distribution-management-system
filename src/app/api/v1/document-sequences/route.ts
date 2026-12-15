import { z } from "zod";
import { handler } from "@/server/http/handler";
import { listSequences } from "@/server/modules/settings/service";

export const GET = handler({ permission: ["settings", "VIEW"], query: z.object({ financialYearId: z.string().min(1) }) }, async ({ query }) =>
  listSequences(query.financialYearId),
);
