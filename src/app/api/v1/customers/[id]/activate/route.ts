import { handler } from "@/server/http/handler";
import { setCustomerStatus } from "@/server/modules/customers/service";

export const POST = handler({ permission: ["customers", "EDIT"] }, async ({ auth, params, meta }) => setCustomerStatus(auth, params.id, "ACTIVE", meta));
