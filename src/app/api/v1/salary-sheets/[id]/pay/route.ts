import { z } from "zod";
import { handler } from "@/server/http/handler";
import { paySheet, paySheetPreview } from "@/server/modules/salary/payments";

/** What Pay sheet would pay and skip now (OD-9). */
export const GET = handler({ permission: ["salary", "POST"] }, async ({ auth, params }) => {
  const p = await paySheetPreview(params.id, auth);
  return { pay: p.pay.map((x) => ({ ...x, amount: x.amount.toFixed(2) })), skipped: p.skipped, total: p.total.toFixed(2) };
});

/** Pay sheet (OD-9): every line's full unpaid amount in one transaction; the actor's own line is skipped. */
export const POST = handler({ permission: ["salary", "POST"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => paySheet(auth, params.id, body, meta));
