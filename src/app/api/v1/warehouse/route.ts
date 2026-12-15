import { z } from "zod";
import { handler } from "@/server/http/handler";
import { updateWarehouse, warehouseSummary } from "@/server/modules/warehouse/service";

export const GET = handler({ permission: ["stock", "VIEW"] }, async () => warehouseSummary());

export const PATCH = handler({ permission: ["stock", "EDIT"], body: z.unknown() }, async ({ auth, body, meta }) => updateWarehouse(auth, body, meta));
