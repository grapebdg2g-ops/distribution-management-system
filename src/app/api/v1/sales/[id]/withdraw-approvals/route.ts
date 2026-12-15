import { handler } from "@/server/http/handler";
import { withdrawSaleApprovals } from "@/server/modules/sales/service";

export const POST = handler({ permission: ["sales", "EDIT"] }, async ({ auth, params, meta }) => withdrawSaleApprovals(auth, params.id, meta));
