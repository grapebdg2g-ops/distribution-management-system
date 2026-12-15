import { handler } from "@/server/http/handler";
import { deletePurchaseReturn, getPurchaseReturn } from "@/server/modules/purchases/returns";

export const GET = handler({ permission: ["purchases", "VIEW"] }, async ({ params }) => getPurchaseReturn(params.id));

export const DELETE = handler({ permission: ["purchases", "DELETE"] }, async ({ auth, params, meta }) => deletePurchaseReturn(auth, params.id, meta));
