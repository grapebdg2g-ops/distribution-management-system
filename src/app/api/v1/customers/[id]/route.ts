import { z } from "zod";
import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { getCustomer, setCustomerStatus, updateCustomer } from "@/server/modules/customers/service";

export const GET = handler({ permission: ["customers", "VIEW"], selfService: true }, async ({ auth, params }) => getCustomer(params.id, scopeOf(auth)));

export const PATCH = handler({ permission: ["customers", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateCustomer(auth, params.id, body, meta));

/** "Delete" deactivates: customers are never deleted (customers:DELETE = deactivate). */
export const DELETE = handler({ permission: ["customers", "DELETE"] }, async ({ auth, params, meta }) => setCustomerStatus(auth, params.id, "INACTIVE", meta));
