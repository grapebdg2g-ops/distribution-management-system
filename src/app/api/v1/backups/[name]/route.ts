import { readFile } from "node:fs/promises";
import path from "node:path";
import { handler } from "@/server/http/handler";
import { AppError } from "@/server/errors";
import { audit } from "@/server/audit";
import { prisma } from "@/server/db";
import { backupDir, isBackupName } from "@/server/modules/settings/backup";

export const GET = handler({ permission: ["settings", "APPROVE"] }, async ({ auth, params, meta }) => {
  if (!isBackupName(params.name)) throw new AppError("NOT_FOUND", "Backup not found");
  const buf = await readFile(path.join(backupDir(), params.name)).catch(() => null);
  if (!buf) throw new AppError("NOT_FOUND", "Backup not found");
  await audit(prisma, { userId: auth.user.id, action: "DOWNLOAD_BACKUP", entity: "Database", entityId: params.name, ...meta });
  return new Response(new Uint8Array(buf), {
    headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${params.name}"` },
  });
});
