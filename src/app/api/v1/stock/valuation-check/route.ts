import { z } from "zod";
import { handler } from "@/server/http/handler";
import { valuationCheck } from "@/server/modules/stock/service";

export const GET = handler({ permission: ["stock", "VIEW"], query: z.object({ asOf: z.string().optional() }) }, async ({ query }) => valuationCheck(query.asOf));
