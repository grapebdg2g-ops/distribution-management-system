import { handler } from "@/server/http/handler";
import { setAreaStatus } from "@/server/modules/sr/areas";

/** Deactivate: no new rep or customer gets the area; those holding it keep it (history). */
export const POST = handler({ permission: ["sr", "EDIT"] }, async ({ auth, params, meta }) => setAreaStatus(auth, params.id, "INACTIVE", meta));
