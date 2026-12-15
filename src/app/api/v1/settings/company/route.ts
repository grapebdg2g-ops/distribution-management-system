import { z } from "zod";
import { handler } from "@/server/http/handler";
import { getCompany, updateCompany } from "@/server/modules/settings/service";

export const GET = handler({ permission: ["settings", "VIEW"] }, async () => getCompany());
export const PATCH = handler({ permission: ["settings", "EDIT"], body: z.unknown() }, async ({ auth, body, meta }) => updateCompany(auth, body as never, meta));
