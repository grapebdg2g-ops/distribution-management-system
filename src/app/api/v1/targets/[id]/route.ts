import { z } from "zod";
import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { getTarget, updateTarget } from "@/server/modules/sr/targets";

export const GET = handler({ permission: ["sr", "VIEW"], selfService: true }, async ({ auth, params }) => getTarget(params.id, scopeOf(auth)));

/** T4, T5, U4: change an unfrozen target's amounts or note with sr:EDIT; the rep and month never change. */
export const PATCH = handler({ permission: ["sr", "EDIT"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => updateTarget(auth, params.id, body, meta));
