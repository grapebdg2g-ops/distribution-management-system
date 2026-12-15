import { handler } from "@/server/http/handler";
import { setCurrentFinancialYear } from "@/server/modules/settings/service";

export const POST = handler({ permission: ["settings", "EDIT"] }, async ({ auth, params, meta }) => setCurrentFinancialYear(auth, params.id, meta));
