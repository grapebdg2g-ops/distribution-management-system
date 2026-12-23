import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import path from "node:path";
import { handler } from "@/server/http/handler";
import { AppError } from "@/server/errors";
import { audit } from "@/server/audit";
import { prisma } from "@/server/db";
import { backupDir, isBackupName } from "@/server/modules/settings/backup";

export const GET = handler({ permission: ["settings", "APPROVE"] }, async ({ auth, params, meta }) => {
  if (!isBackupName(params.name)) throw new AppError("NOT_FOUND", "Backup not found");
  const file = await open(path.join(backupDir(), params.name)).catch(() => null);
  if (!file) throw new AppError("NOT_FOUND", "Backup not found");
  await audit(prisma, { userId: auth.user.id, action: "DOWNLOAD_BACKUP", entity: "Database", entityId: params.name, ...meta });
  // Sent piece by piece: with the attachments in it, an archive can be larger than the server's memory.
  const size = (await file.stat()).size;
  return new Response(Readable.toWeb(file.createReadStream()) as ReadableStream, {
    headers: { "Content-Type": "application/octet-stream", "Content-Length": String(size), "Content-Disposition": `attachment; filename="${params.name}"`, "Cache-Control": "private, no-store" },
  });
});
