import { handler } from "@/server/http/handler";
import { setAreaStatus } from "@/server/modules/sr/areas";

export const POST = handler({ permission: ["sr", "EDIT"] }, async ({ auth, params, meta }) => setAreaStatus(auth, params.id, "ACTIVE", meta));
