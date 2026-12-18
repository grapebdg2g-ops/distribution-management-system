import { handler } from "@/server/http/handler";
import { markRead } from "@/server/modules/notifications/service";

export const POST = handler({ selfService: true }, async ({ auth, params }) => markRead(auth.user.id, params.id));
