import { z } from "zod";
import { handler } from "@/server/http/handler";
import { updateSequence } from "@/server/modules/settings/service";

export const PATCH = handler({ permission: ["settings", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) =>
  updateSequence(auth, params.id, body as never, meta),
);
