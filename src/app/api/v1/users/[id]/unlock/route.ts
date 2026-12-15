import { handler } from "@/server/http/handler";
import { unlockUser } from "@/server/modules/users/service";

export const POST = handler({ permission: ["users", "EDIT"] }, async ({ auth, params, meta }) => unlockUser(auth, params.id, meta));
