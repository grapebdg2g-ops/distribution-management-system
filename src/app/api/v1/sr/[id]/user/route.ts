import { z } from "zod";
import { handler } from "@/server/http/handler";
import { setRepUser } from "@/server/modules/sr/service";

/** Link / unlink the SR/DSR's self-service user account (P5-Q5; part of the rep profile, sr:EDIT). */
export const PUT = handler({ permission: ["sr", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => setRepUser(auth, params.id, body, meta));
