import { z } from "zod";
import { handler } from "@/server/http/handler";
import { supplierOptions } from "@/server/modules/suppliers/service";

export const GET = handler({ permission: ["suppliers", "VIEW"], query: z.object({ search: z.string().max(100).optional() }) }, async ({ query }) => supplierOptions(query.search));
