import { z } from "zod";
import { handler } from "@/server/http/handler";
import { getRep, updateRep } from "@/server/modules/sr/service";
import { scopeOf } from "@/server/modules/sr/scope";

export const GET = handler({ permission: ["sr", "VIEW"], selfService: true }, async ({ auth, params }) => getRep(params.id, scopeOf(auth)));

/** Edit, deactivate or reactivate an SR/DSR (sr:EDIT). SR/DSRs are never deleted. */
export const PATCH = handler({ permission: ["sr", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateRep(auth, params.id, body, meta));
