import "server-only";
import { mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { AppError } from "../../errors";
import { audit } from "../../audit";
import { prisma } from "../../db";
import type { AuthContext } from "../../auth/session";
import { BACKUP_NAME, writeBackup } from "../../files/backup-archive";
import { uploadRoot } from "../../files/storage";

export const backupDir = () => path.resolve(/*turbopackIgnore: true*/ process.env.BACKUP_DIR ?? "./backups");

export function isBackupName(name: string) {
  return BACKUP_NAME.test(name);
}

export async function listBackups() {
  await mkdir(backupDir(), { recursive: true });
  const names = (await readdir(backupDir())).filter(isBackupName);
  // Read fields explicitly: Stats dates are prototype getters, so spreading a Stats object loses them.
  const files = await Promise.all(
    names.map(async (name) => {
      const st = await stat(path.join(/*turbopackIgnore: true*/ backupDir(), name));
      return { name, sizeBytes: st.size, createdAt: st.mtime.toISOString() };
    }),
  );
  return files.sort((a, b) => b.name.localeCompare(a.name));
}

/** Database and files in one archive (src/server/files/backup-archive.ts); restore with scripts/restore.sh. */
export async function createBackup(actor: AuthContext, meta: { ip?: string | null; requestId?: string | null }) {
  const b = await writeBackup({ databaseUrl: process.env.DATABASE_URL ?? "", backupDir: backupDir(), uploadDir: uploadRoot() }).catch((e: Error) => {
    console.error(`[backup] ${e.message}`);
    throw new AppError("INTERNAL", `Backup failed: ${e.message}`);
  });
  if (b.problems.length) console.error(`[backup] ${b.name}: ${b.problems.join("; ")}`);
  await audit(prisma, { userId: actor.user.id, action: "BACKUP", entity: "Database", entityId: b.name, after: { sizeBytes: b.sizeBytes, files: b.files, problems: b.problems }, ...meta });
  return { name: b.name, sizeBytes: b.sizeBytes, createdAt: b.createdAt.toISOString(), files: b.files, problems: b.problems };
}
