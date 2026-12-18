import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { achievementDetail } from "@/server/modules/sr/targets";
import { targetDetailSchema } from "@/lib/validation/targets";

/** The posted documents behind one rep's achievement for one month (drill-down). */
export const GET = handler({ permission: ["sr", "VIEW"], query: targetDetailSchema, selfService: true }, async ({ auth, query }) => achievementDetail(query, scopeOf(auth)));
