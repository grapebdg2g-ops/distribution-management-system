import { handler } from "@/server/http/handler";
import { setAccountActive } from "@/server/modules/accounting/coa";

export const POST = handler({ permission: ["accounting", "EDIT"] }, async ({ auth, params, meta }) => setAccountActive(auth, params.id, false, meta));
