import { z } from "zod";
import { handler } from "@/server/http/handler";
import { deletePurchase, getPurchase, updatePurchase } from "@/server/modules/purchases/service";

export const GET = handler({ permission: ["purchases", "VIEW"] }, async ({ params }) => getPurchase(params.id));

export const PATCH = handler({ permission: ["purchases", "EDIT"], body: z.unknown() }, async ({ auth, params, body, meta }) => updatePurchase(auth, params.id, body, meta));

export const DELETE = handler({ permission: ["purchases", "DELETE"] }, async ({ auth, params, meta }) => deletePurchase(auth, params.id, meta));
