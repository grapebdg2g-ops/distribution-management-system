import { z } from "zod";
import { handler } from "@/server/http/handler";
import { reverseDeposit } from "@/server/modules/sr/deposits";

/** C3, D2: sr:APPROVE and accounting:APPROVE (the second checked in the service), reason; threshold model of Phase 4 D7. */
export const POST = handler({ permission: ["sr", "APPROVE"], body: z.unknown(), idempotent: true },
  async ({ auth, params, body, meta }) => reverseDeposit(auth, params.id, body, meta));
