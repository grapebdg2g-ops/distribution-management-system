import { handler } from "@/server/http/handler";
import { removeSpecialPrice } from "@/server/modules/customers/service";

export const DELETE = handler({ permission: ["customers", "EDIT"] }, async ({ auth, params, meta }) => removeSpecialPrice(auth, params.id, params.productId, meta));
