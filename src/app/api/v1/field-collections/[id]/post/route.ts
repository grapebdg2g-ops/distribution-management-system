import { handler } from "@/server/http/handler";
import { postFieldCollection } from "@/server/modules/sr/field-collections";

/** C2: sr:POST, never by the user who entered it; D1: blocked when the customer's SR/DSR changed since entry. */
export const POST = handler({ permission: ["sr", "POST"], idempotent: true }, async ({ auth, params, meta }) => postFieldCollection(auth, params.id, meta));
