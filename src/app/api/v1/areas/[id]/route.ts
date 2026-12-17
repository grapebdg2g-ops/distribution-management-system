import { z } from "zod";
import { handler } from "@/server/http/handler";
import { updateArea } from "@/server/modules/sr/areas";

/** Rename / describe an area (sr:EDIT, B1). Areas are never deleted. */
export const PATCH = handler({ permission: ["sr", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateArea(auth, params.id, body, meta));
