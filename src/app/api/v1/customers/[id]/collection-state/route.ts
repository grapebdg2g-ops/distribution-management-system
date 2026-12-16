import { handler } from "@/server/http/handler";
import { customerCollectionState } from "@/server/modules/sales/collections";

/** Open invoices and unallocated collections of a customer, for the collection screen. */
export const GET = handler({ permission: ["sales", "VIEW"] }, async ({ params }) => customerCollectionState(params.id));
