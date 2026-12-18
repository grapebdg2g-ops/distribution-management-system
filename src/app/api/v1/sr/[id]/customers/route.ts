import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { getRep } from "@/server/modules/sr/service";
import { repCustomers } from "@/server/modules/sr/assignments";

/** Customers currently assigned to the SR/DSR (a self-service account: its own rep only). */
export const GET = handler({ permission: ["sr", "VIEW"], selfService: true }, async ({ auth, params }) => {
  await getRep(params.id, scopeOf(auth));
  return repCustomers(params.id);
});
