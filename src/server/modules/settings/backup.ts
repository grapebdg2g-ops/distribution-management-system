import "server-only";
import { mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { AppError } from "../../errors";
import { audit } from "../../audit";
import { prisma } from "../../db";
import type { AuthContext } from "../../auth/session";
import { BACKUP_NAME, backupRecipients, backupTime, writeBackup } from "../../files/backup-archive";
import { readLastRun } from "../../files/backup-copy";
import { formatDateTime } from "@/lib/dates";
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

/** A nightly backup and some hours of grace (OD-49). */
export const BACKUP_MAX_AGE_HOURS = 26;
export type BackupNotice = { tone: "warning" | "info"; text: string };

/** What is wrong with the backups, for the backup screen. Nothing here is stored: it is read from the backup folder each time. */
export async function backupNotices(now = new Date()): Promise<BackupNotice[]> {
  const old = (d: Date | null) => !d || now.getTime() - d.getTime() > BACKUP_MAX_AGE_HOURS * 3600_000;
  const warning = (text: string): BackupNotice => ({ tone: "warning", text }), info = (text: string): BackupNotice => ({ tone: "info", text });
  const [names, last] = [(await listBackups()).map((b) => b.name), await readLastRun(backupDir())];
  const newest = names.length ? backupTime(names[0]) : null;
  const out: BackupNotice[] = [];
  if (!newest) out.push(warning("There is no backup yet."));
  else if (old(newest)) out.push(warning(`The last backup is older than ${BACKUP_MAX_AGE_HOURS} hours (${formatDateTime(newest)}). The nightly backup did not run: check it on the server.`));
  if (last?.error) out.push(warning(`The nightly backup of ${formatDateTime(last.at)} failed: ${last.error}`));
  if (last?.problems.length) out.push(warning(`The nightly backup of ${formatDateTime(last.at)} found ${last.problems.length} stored file(s) missing or changed: ${last.problems.slice(0, 5).join("; ")}`));
  if (process.env.BACKUP_COPY_TO?.trim()) {
    const ok = last?.copy?.lastOk ? new Date(last.copy.lastOk) : null;
    if (last?.copy?.error || old(ok)) out.push(warning(`The copy away from this server is not up to date (last one: ${ok ? formatDateTime(ok) : "none"}).${last?.copy?.error ? ` ${last.copy.error}` : ""}`));
  } else out.push(info("No place for copies away from this server is set (BACKUP_COPY_TO). If this server is lost, its backups are lost with it."));
  if (!process.env.BACKUP_RECIPIENT?.trim()) out.push(info("Backups are not encrypted (BACKUP_RECIPIENT is not set). Whoever gets a file can read everything in it."));
  return out;
}

/** Database and files in one archive (src/server/files/backup-archive.ts); restore with scripts/restore.sh. */
export async function createBackup(actor: AuthContext, meta: { ip?: string | null; requestId?: string | null }) {
  const b = await (async () => writeBackup({ databaseUrl: process.env.DATABASE_URL ?? "", backupDir: backupDir(), uploadDir: uploadRoot(), recipients: backupRecipients() }))().catch((e: Error) => {
    console.error(`[backup] ${e.message}`);
    throw new AppError("INTERNAL", `Backup failed: ${e.message}`);
  });
  if (b.problems.length) console.error(`[backup] ${b.name}: ${b.problems.join("; ")}`);
  await audit(prisma, { userId: actor.user.id, action: "BACKUP", entity: "Database", entityId: b.name, after: { sizeBytes: b.sizeBytes, files: b.files, problems: b.problems }, ...meta });
  return { name: b.name, sizeBytes: b.sizeBytes, createdAt: b.createdAt.toISOString(), files: b.files, problems: b.problems };
}
