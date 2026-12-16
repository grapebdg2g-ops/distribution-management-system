import { handler } from "@/server/http/handler";
import { returnableLines } from "@/server/modules/sales/returns";

export const GET = handler({ permission: ["sales", "VIEW"] }, async ({ params }) => returnableLines(params.id));
