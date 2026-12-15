import { handler } from "@/server/http/handler";
import { commitImport } from "@/server/modules/imports/service";

export const POST = handler({ permission: ["imports", "POST"], idempotent: true }, async ({ auth, params, meta }) => commitImport(auth, params.id, meta));
