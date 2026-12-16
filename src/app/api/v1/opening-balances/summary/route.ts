import { handler } from "@/server/http/handler";
import { openingSummary } from "@/server/modules/accounting/opening";

/** M6: every opening entry, totals by category, the go-live trial balance and the verification checks. */
export const GET = handler({ permission: ["accounting", "VIEW"] }, async () => openingSummary());
