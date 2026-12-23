import { handler } from "@/server/http/handler";
import { getSheet } from "@/server/modules/salary/sheets";

export const GET = handler({ permission: ["salary", "VIEW"] }, async ({ auth, params }) => getSheet(params.id, auth));
