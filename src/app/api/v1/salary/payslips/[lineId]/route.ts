import { handler } from "@/server/http/handler";
import { getPayslip } from "@/server/modules/salary/reports";

/** A payslip (S14: salary:VIEW; OD-12: lines of posted sheets with pay only). */
export const GET = handler({ permission: ["salary", "VIEW"] }, async ({ params }) => getPayslip(params.lineId));
