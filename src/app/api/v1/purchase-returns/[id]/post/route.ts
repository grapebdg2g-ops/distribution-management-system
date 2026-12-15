import { handler } from "@/server/http/handler";
import { postPurchaseReturn } from "@/server/modules/purchases/returns";

export const POST = handler({ permission: ["purchases", "POST"], idempotent: true }, async ({ auth, params, meta }) => postPurchaseReturn(auth, params.id, meta));
