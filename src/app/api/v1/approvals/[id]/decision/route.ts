import { handler } from "@/server/http/handler";
import { decide } from "@/server/modules/approvals/decide";
import { decisionSchema } from "@/lib/validation/stock";

export const POST = handler({ permission: ["approvals", "APPROVE"], body: decisionSchema, idempotent: true }, async ({ auth, params, body, meta }) =>
  decide(auth, params.id, body.decision, body.note, meta),
);
