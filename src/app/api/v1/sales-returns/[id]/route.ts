import { handler } from "@/server/http/handler";
import { deleteSalesReturn, getSalesReturn } from "@/server/modules/sales/returns";

export const GET = handler({ permission: ["sales", "VIEW"] }, async ({ params }) => getSalesReturn(params.id));

/** Drafts only; posted returns are never deleted (the service refuses). */
export const DELETE = handler({ permission: ["sales", "DELETE"] }, async ({ auth, params, meta }) => deleteSalesReturn(auth, params.id, meta));
