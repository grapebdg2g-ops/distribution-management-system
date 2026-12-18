import { handler } from "@/server/http/handler";
import { getFieldCollection } from "@/server/modules/sr/field-collections";

export const GET = handler({ permission: ["sr", "VIEW"], selfService: true }, async ({ auth, params }) => getFieldCollection(params.id, auth));
