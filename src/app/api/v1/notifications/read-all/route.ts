import { handler } from "@/server/http/handler";
import { markAllRead } from "@/server/modules/notifications/service";

export const POST = handler({}, async ({ auth }) => markAllRead(auth.user.id));
