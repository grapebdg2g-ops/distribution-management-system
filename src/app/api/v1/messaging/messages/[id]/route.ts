import { handler } from "@/server/http/handler";
import { getMessage } from "@/server/modules/messaging/log";

/** One message with its text; recipient masked (messaging:VIEW). */
export const GET = handler({ permission: ["messaging", "VIEW"] }, async ({ auth, params }) => getMessage(auth, params.id));
