import { z } from "zod";
import { handler } from "@/server/http/handler";
import { previewReminders } from "@/server/modules/messaging/reminders";

/** Preview a due-reminder batch: each customer and channel marked will send or skipped with the reason. Nothing is queued. */
export const POST = handler({ permission: ["messaging", "CREATE"], body: z.unknown() }, async ({ auth, body }) => previewReminders(auth, body));
