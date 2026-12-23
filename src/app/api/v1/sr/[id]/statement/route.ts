import { z } from "zod";
import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { repStatement } from "@/server/modules/sr/ledger";

const q = z.object({
  account: z.enum(["SR_RECEIVABLE", "COMMISSION_PAYABLE"]).default("SR_RECEIVABLE"),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** The rep's SR/DSR Receivable or Commission Payable statement, from journal lines (self-service: own rep only). */
export const GET = handler({ permission: ["sr", "VIEW"], query: q, selfService: true }, async ({ auth, params, query }) =>
  repStatement(params.id, query.account, { from: query.from, to: query.to }, scopeOf(auth)));
