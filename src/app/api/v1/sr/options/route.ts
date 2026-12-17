import { handler } from "@/server/http/handler";
import { forbidden } from "@/server/errors";
import { canPickRep, repOptions } from "@/server/modules/sr/service";
import { scopeOf } from "@/server/modules/sr/scope";

/** Active SR/DSRs to pick on orders, invoices and collections. */
export const GET = handler({ selfService: true }, async ({ auth }) => {
  if (!canPickRep(auth)) throw forbidden();
  return repOptions([], scopeOf(auth));
});
