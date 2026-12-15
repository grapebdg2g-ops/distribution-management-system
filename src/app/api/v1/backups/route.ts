import { handler } from "@/server/http/handler";
import { createBackup, listBackups } from "@/server/modules/settings/backup";

export const GET = handler({ permission: ["settings", "APPROVE"] }, async () => listBackups());
export const POST = handler({ permission: ["settings", "APPROVE"] }, async ({ auth, meta }) => createBackup(auth, meta));
