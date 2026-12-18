import { z } from "zod";
import { handler } from "@/server/http/handler";
import { listNotifications } from "@/server/modules/notifications/service";

export const GET = handler({ selfService: true, query: z.object({ unread: z.string().optional() }) }, async ({ auth, query }) =>
  listNotifications(auth.user.id, { unreadOnly: query.unread === "true" }),
);
