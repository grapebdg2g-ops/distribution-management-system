import { z } from "zod";
import { handler } from "@/server/http/handler";
import { createUnit, listUnits } from "@/server/modules/catalog/service";

export const GET = handler({ permission: ["products", "VIEW"] }, async () => listUnits());

export const POST = handler({ permission: ["products", "CREATE"], body: z.unknown() }, async ({ auth, body, meta }) => createUnit(auth, body, meta));
