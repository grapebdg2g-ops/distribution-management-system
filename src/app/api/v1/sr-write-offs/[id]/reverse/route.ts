import { z } from "zod";
import { handler } from "@/server/http/handler";
import { reverseAdjustment } from "@/server/modules/sr/adjustments";

/** R1: sr:APPROVE and accounting:APPROVE (the second checked in the service), reason; threshold model as E1 / D2. */
export const POST = handler({ permission: ["sr", "APPROVE"], body: z.unknown(), idempotent: true },
  async ({ auth, params, body, meta }) => reverseAdjustment(auth, "writeOff", params.id, body, meta));
