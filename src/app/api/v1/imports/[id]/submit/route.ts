import { handler } from "@/server/http/handler";
import { submitImport } from "@/server/modules/imports/service";

export const POST = handler({ permission: ["imports", "POST"] }, async ({ auth, params, meta }) => submitImport(auth, params.id, meta));
