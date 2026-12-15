import { handler } from "@/server/http/handler";
import { submitAdjustment } from "@/server/modules/stock/service";

export const POST = handler({ permission: ["stock", "CREATE"] }, async ({ auth, params, meta }) => submitAdjustment(auth, params.id, meta));
