import { z } from "zod";
import { handler } from "@/server/http/handler";
import { updateRep } from "@/server/modules/sr/service";

/** Edit, deactivate or reactivate an SR/DSR (sr:EDIT). SR/DSRs are never deleted. */
export const PATCH = handler({ permission: ["sr", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateRep(auth, params.id, body, meta));
