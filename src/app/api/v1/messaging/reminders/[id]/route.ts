import { handler } from "@/server/http/handler";
import { getBatch } from "@/server/modules/messaging/reminders";

/** One due-reminder batch: messages and skipped customers with the reason (messaging:CREATE and customers:VIEW). */
export const GET = handler({ permission: ["messaging", "CREATE"] }, async ({ auth, params }) => getBatch(auth, params.id));
