import { handler } from "@/server/http/handler";
import { refreshCount } from "@/server/modules/stock/counts";

export const POST = handler({ permission: ["stock", "CREATE"], idempotent: true }, async ({ auth, params, meta }) => refreshCount(auth, params.id, meta));
