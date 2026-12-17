import { z } from "zod";
import { handler } from "@/server/http/handler";
import { forbidden } from "@/server/errors";
import { can } from "@/server/auth/session";
import { areaChoices } from "@/server/modules/sr/areas";

const q = z.object({ keep: z.string().max(40).optional() });

/** Active areas to choose on customer and SR/DSR forms (area names only: no customer or rep data). */
export const GET = handler({ query: q, selfService: true }, async ({ auth, query }) => {
  if (!can(auth, "customers", "CREATE") && !can(auth, "customers", "EDIT") && !can(auth, "sr", "VIEW")) throw forbidden();
  return areaChoices([query.keep]);
});
