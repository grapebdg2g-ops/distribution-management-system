import { handler, listQuery, paged } from "@/server/http/handler";
import { listMessages, logFilters } from "@/server/modules/messaging/log";

/** Delivery log, newest first; recipients masked (messaging:VIEW). */
export const GET = handler({ permission: ["messaging", "VIEW"], query: listQuery.extend(logFilters.shape) }, async ({ auth, query }) => {
  const { rows, total } = await listMessages(auth, query);
  return paged(rows, total, query);
});
