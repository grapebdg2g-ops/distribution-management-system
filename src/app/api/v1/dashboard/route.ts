import { handler } from "@/server/http/handler";
import { getDashboard } from "@/server/modules/dashboard/queries";

/** Only the sections the caller's permissions allow are computed; the rest are null. */
export const GET = handler({ permission: ["dashboard", "VIEW"], selfService: true }, async ({ auth }) => getDashboard(auth));
