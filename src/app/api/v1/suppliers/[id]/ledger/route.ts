import { z } from "zod";
import { handler } from "@/server/http/handler";
import { supplierLedger } from "@/server/modules/suppliers/service";

const q = z.object({ from: z.string().optional(), to: z.string().optional() });

export const GET = handler({ permission: ["suppliers", "VIEW"], query: q }, async ({ params, query }) => supplierLedger(params.id, query.from, query.to));
