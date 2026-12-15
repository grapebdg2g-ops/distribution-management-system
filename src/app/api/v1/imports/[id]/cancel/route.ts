import { handler } from "@/server/http/handler";
import { cancelImport } from "@/server/modules/imports/service";

export const POST = handler({ permission: ["imports", "CREATE"] }, async ({ auth, params, meta }) => cancelImport(auth, params.id, meta));
