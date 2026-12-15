import { z } from "zod";
import { handler } from "@/server/http/handler";
import { productOptions } from "@/server/modules/catalog/service";

/** Product picker on purchase / adjustment forms (any user who can see products). */
export const GET = handler({ permission: ["products", "VIEW"], query: z.object({ search: z.string().max(100).optional() }) }, async ({ query }) => productOptions(query.search));
