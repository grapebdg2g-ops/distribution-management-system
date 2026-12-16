import { handler } from "@/server/http/handler";
import { getCollection } from "@/server/modules/sales/collections";

export const GET = handler({ permission: ["sales", "VIEW"] }, async ({ params }) => getCollection(params.id));
