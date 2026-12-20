import { z } from "zod";
import { handler } from "@/server/http/handler";
import { setEmployeeUser } from "@/server/modules/staff/service";

/** Link or unlink (userId null) the login of an employee who is not an SR/DSR (staff:EDIT). */
export const PUT = handler({ permission: ["staff", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => setEmployeeUser(auth, params.id, body, meta));
