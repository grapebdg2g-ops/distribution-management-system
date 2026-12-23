import { z } from "zod";
import { handler } from "@/server/http/handler";
import { reverseFieldCollection } from "@/server/modules/sr/field-collections";

/** E1, F1: sr:APPROVE and accounting:APPROVE (the second checked in the service), reason; threshold model of Phase 4 D7. */
export const POST = handler({ permission: ["sr", "APPROVE"], body: z.unknown(), idempotent: true },
  async ({ auth, params, body, meta }) => reverseFieldCollection(auth, params.id, body, meta));
