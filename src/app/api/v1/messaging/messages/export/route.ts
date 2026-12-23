import { handler } from "@/server/http/handler";
import { csvResponse } from "@/server/http/csv";
import { exportMessages, logFilters } from "@/server/modules/messaging/log";

/** CSV of the delivery log for the same filters: recipients masked, no message text; audited EXPORT (messaging:VIEW). */
export const GET = handler({ permission: ["messaging", "VIEW"], query: logFilters }, async ({ auth, query, meta }) => csvResponse("delivery-log.csv", await exportMessages(auth, query, meta)));
