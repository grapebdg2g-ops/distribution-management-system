import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { listAdjustments, requestAdjustment } from "@/server/modules/sr/adjustments";

const q = listQuery.extend({ status: z.enum(["PENDING", "POSTED", "REJECTED"]).optional(), repId: z.string().max(40).optional() });

export const GET = handler({ permission: ["sr", "VIEW"], query: q, selfService: true }, async ({ auth, query }) => {
  const { rows, total } = await listAdjustments("writeOff", query, scopeOf(auth));
  return paged(rows, total, query);
});

/** Requested with sr:POST; posts only when another user holding sr:APPROVE and accounting:APPROVE approves it (B3). */
export const POST = handler({ permission: ["sr", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, body, meta }) => requestAdjustment(auth, "writeOff", body, meta));
