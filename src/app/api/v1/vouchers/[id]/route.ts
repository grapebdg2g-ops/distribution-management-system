import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deleteVoucher, getVoucher, updateVoucher } from "@/server/modules/accounting/vouchers";

export const GET = handler({ permission: ["accounting", "VIEW"] }, async ({ params }) => getVoucher(params.id));
export const PATCH = handler({ permission: ["accounting", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateVoucher(auth, params.id, body, meta));
export const DELETE = handler({ permission: ["accounting", "DELETE"] }, async ({ auth, params, meta }) => deleteVoucher(auth, params.id, meta));
