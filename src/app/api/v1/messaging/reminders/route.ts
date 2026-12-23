import { z } from "zod";
import { handler, listQuery, paged } from "@/server/http/handler";
import { listBatches, queueReminders } from "@/server/modules/messaging/reminders";

/** Due-reminder batches (messaging:CREATE; docs/PHASE5_STEP7_PLAN.md §6). SR self-service is refused. */
export const GET = handler({ permission: ["messaging", "CREATE"], query: listQuery }, async ({ auth, query }) => {
  const { rows, total } = await listBatches(auth, query);
  return paged(rows, total, query);
});

/** Queue one batch of due reminders for the filters given; skipped customers are returned with the reason. */
export const POST = handler({ permission: ["messaging", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) => queueReminders(auth, body, meta));
