import { handler } from "@/server/http/handler";
import { prisma } from "@/server/db";
import { assertCustomerInScope, scopeOf } from "@/server/modules/sr/scope";
import { customerCollectionState } from "@/server/modules/sales/collections";

/**
 * Open invoices and unallocated collections of a customer, for the collection and field-collection screens.
 * A self-service account (P5-Q5) reaches only a customer currently assigned to its own rep; any other is "not found".
 */
export const GET = handler({ permission: ["sales", "VIEW"], selfService: true }, async ({ auth, params }) => {
  await assertCustomerInScope(prisma, scopeOf(auth), params.id);
  return customerCollectionState(params.id);
});
