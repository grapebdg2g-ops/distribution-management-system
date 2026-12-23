import { z } from "zod";
import { handler } from "@/server/http/handler";
import { getEmployee, updateEmployee } from "@/server/modules/staff/service";

export const GET = handler({ permission: ["staff", "VIEW"] }, async ({ params }) => getEmployee(params.id));

/** Edit, deactivate (exit date and reason, P2) or reactivate an employee (staff:EDIT). Employees are never deleted. */
export const PATCH = handler({ permission: ["staff", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateEmployee(auth, params.id, body, meta));
