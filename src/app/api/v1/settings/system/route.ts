import { handler } from "@/server/http/handler";
import { getSettings, updateSettings } from "@/server/modules/settings/service";
import { settingsUpdateSchema } from "@/lib/validation/settings";

export const GET = handler({ permission: ["settings", "VIEW"] }, async () => getSettings());
export const PATCH = handler({ permission: ["settings", "EDIT"], body: settingsUpdateSchema }, async ({ auth, body, meta }) =>
  updateSettings(auth, body.values, meta),
);
