import { z } from "zod";
import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { customerOptions } from "@/server/modules/customers/service";

const q = z.object({ search: z.string().max(100).optional(), walkIn: z.enum(["0", "1"]).optional() });

export const GET = handler({ permission: ["customers", "VIEW"], query: q, selfService: true }, async ({ auth, query }) =>
  customerOptions(query.search, { includeWalkIn: query.walkIn !== "0", scope: scopeOf(auth) }));
