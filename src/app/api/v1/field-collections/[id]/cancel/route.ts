import { z } from "zod";
import { handler } from "@/server/http/handler";
import { cancelFieldCollection } from "@/server/modules/sr/field-collections";

/** E2: the entry creator (a Sales Representative only own entries) or any sr:POST user; reason required. */
export const POST = handler({ permission: ["sr", "VIEW"], body: z.unknown(), idempotent: true, selfService: true },
  async ({ auth, params, body, meta }) => cancelFieldCollection(auth, params.id, body, meta));
