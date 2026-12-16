import { z } from "zod";
import { handler } from "@/server/http/handler";
import { forbidden } from "@/server/errors";
import { can } from "@/server/auth/session";
import { saleProductOptions } from "@/server/modules/sales/service";

const q = z.object({ search: z.string().max(100).optional(), customerId: z.string().max(40).optional(), channel: z.enum(["RETAIL", "WHOLESALE"]).optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), ids: z.string().max(8200).optional() });

/** Products with the customer's resolved price and stock, for invoice and order screens. */
export const GET = handler({ query: q }, async ({ auth, query }) => {
  if (!can(auth, "sales", "CREATE") && !can(auth, "sales", "EDIT") && !can(auth, "orders", "CREATE") && !can(auth, "orders", "EDIT")) throw forbidden();
  return saleProductOptions({ ...query, ids: query.ids ? query.ids.split(",").slice(0, 200) : undefined });
});
