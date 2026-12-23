import { handler } from "@/server/http/handler";
import { retryMessage } from "@/server/modules/messaging/log";

/** Put a FAILED message back in the queue, attempts kept; audited (messaging:CREATE, OD-21). */
export const POST = handler({ permission: ["messaging", "CREATE"] }, async ({ auth, params, meta }) => retryMessage(auth, params.id, meta));
