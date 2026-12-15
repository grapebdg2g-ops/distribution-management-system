import { z } from "zod";
import { handler } from "@/server/http/handler";
import { createFinancialYear, listFinancialYears } from "@/server/modules/settings/service";

export const GET = handler({ permission: ["settings", "VIEW"] }, async () => listFinancialYears());
export const POST = handler({ permission: ["settings", "EDIT"], body: z.unknown() }, async ({ auth, body, meta }) => createFinancialYear(auth, body as never, meta));
