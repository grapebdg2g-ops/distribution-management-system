import { handler } from "@/server/http/handler";
import { getImport } from "@/server/modules/imports/service";

export const GET = handler({ permission: ["imports", "VIEW"] }, async ({ params }) => getImport(params.id));
