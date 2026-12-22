import { handler } from "@/server/http/handler";
import { listTemplates } from "@/server/modules/messaging/templates";

/** Message templates, one per event and channel (messaging:VIEW). */
export const GET = handler({ permission: ["messaging", "VIEW"] }, async () => listTemplates());
