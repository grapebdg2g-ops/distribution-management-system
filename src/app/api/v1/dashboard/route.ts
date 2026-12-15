import { handler } from "@/server/http/handler";
import { getDashboard } from "@/server/modules/dashboard/queries";

export const GET = handler({ permission: ["dashboard", "VIEW"] }, async () => getDashboard());
