import { z } from "zod";
import { handler } from "@/server/http/handler";
import { scopeOf } from "@/server/modules/sr/scope";
import { assignmentHistory, setCustomerRep } from "@/server/modules/sr/assignments";

/** Assignment history of the customer (P5-Q4). */
export const GET = handler({ permission: ["customers", "VIEW"], selfService: true }, async ({ auth, params }) => assignmentHistory(params.id, scopeOf(auth)));

/** Assign, reassign or unassign the customer's SR/DSR: sr:EDIT and a reason (P5-Q4, B5). */
export const PUT = handler({ permission: ["sr", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => setCustomerRep(auth, params.id, body, meta));
