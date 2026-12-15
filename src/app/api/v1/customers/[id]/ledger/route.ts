import { z } from "zod";
import { handler } from "@/server/http/handler";
import { customerLedger } from "@/server/modules/customers/service";

const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

export const GET = handler({ permission: ["customers", "VIEW"], query: q }, async ({ params, query }) => customerLedger(params.id, query.from, query.to));
