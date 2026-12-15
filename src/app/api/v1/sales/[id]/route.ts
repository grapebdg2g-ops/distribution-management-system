import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deleteSale, getSale, updateSale } from "@/server/modules/sales/service";

export const GET = handler({ permission: ["sales", "VIEW"] }, async ({ params }) => getSale(params.id));

export const PATCH = handler({ permission: ["sales", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updateSale(auth, params.id, body, meta));

/** Deletes a draft only; posted invoices are never deleted (the service refuses). */
export const DELETE = handler({ permission: ["sales", "DELETE"] }, async ({ auth, params, meta }) => deleteSale(auth, params.id, meta));
