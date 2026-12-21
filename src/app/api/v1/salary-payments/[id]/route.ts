import { handler } from "@/server/http/handler";
import { getPayment } from "@/server/modules/salary/payments";

export const GET = handler({ permission: ["salary", "VIEW"] }, async ({ auth, params }) => getPayment(params.id, auth));
