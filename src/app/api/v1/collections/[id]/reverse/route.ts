import { z } from "zod";
import { handler } from "@/server/http/handler";
import { reverseCollection } from "@/server/modules/sales/collections";

export const POST = handler({ permission: ["sales", "APPROVE"], body: z.unknown(), idempotent: true }, async ({ auth, params, body, meta }) => reverseCollection(auth, params.id, body, meta));
