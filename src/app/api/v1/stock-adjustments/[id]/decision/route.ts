import { handler } from "@/server/http/handler";
import { decideAdjustment } from "@/server/modules/stock/service";
import { decisionSchema } from "@/lib/validation/stock";

export const POST = handler({ permission: ["approvals", "APPROVE"], body: decisionSchema, idempotent: true }, async ({ auth, params, body, meta }) =>
  decideAdjustment(auth, params.id, body.decision, body.note, meta),
);
