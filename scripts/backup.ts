/** Called by scripts/backup.sh: one archive with database and files, the retention, and the copy away from the server. Settings from .env. */
import "dotenv/config";
import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { BACKUP_NAME, backupRecipients, writeBackup } from "../src/server/files/backup-archive";
import { copyBackups, isCopyDestination, readLastRun, writeLastRun, type LastRun } from "../src/server/files/backup-copy";

const whole = (name: string, standard: number) => {
  const n = Number(process.env[name] || standard);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a whole number, 1 or more.`);
  return n;
};
const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 400);

async function main() {
  const backupDir = path.resolve(process.env.BACKUP_DIR || "./backups"), to = process.env.BACKUP_COPY_TO?.trim();
  await mkdir(backupDir, { recursive: true, mode: 0o700 });
  const before = await readLastRun(backupDir);
  const result: LastRun = { at: new Date().toISOString(), error: null, problems: [], copy: to ? { error: null, lastOk: before?.copy?.lastOk ?? null } : null };
  try {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set (put it in .env or the environment).");
    const keep = whole("BACKUP_KEEP", 14), days = whole("BACKUP_COPY_DAYS", 365), recipients = backupRecipients();
    if (to && !isCopyDestination(to)) throw new Error("BACKUP_COPY_TO must be NAME:folder, with NAME set up by `rclone config`, or a folder starting with /. Settings such as a password do not belong into it: they would appear in the log.");
    if (to && !recipients.length) throw new Error("BACKUP_COPY_TO is set, but BACKUP_RECIPIENT is not: only encrypted backups may leave the server.");
    const b = await writeBackup({ databaseUrl: process.env.DATABASE_URL, backupDir, uploadDir: path.resolve(process.env.UPLOAD_DIR || "./storage/uploads"), recipients });
    result.problems = b.problems;
    console.log(`Backup written: ${b.file} (${(b.sizeBytes / 1048576).toFixed(1)} MB, database and ${b.files} file(s), ${recipients.length ? "encrypted" : "NOT encrypted"})`);
    if (to) {
      try {
        const { removed } = await copyBackups({ backupDir, to, days });
        result.copy!.lastOk = new Date().toISOString();
        console.log(`Copied to ${to} and compared.${removed.length ? ` Removed there, older than ${days} days: ${removed.join(", ")}` : ""}`);
      } catch (e) {
        result.copy!.error = text(e);
        console.error(`The backup is on this server, but the copy to ${to} failed; the next run sends it again: ${text(e)}`);
      }
    }
    // After the copy. Names sort by time, old .dump backups included.
    for (const old of (await readdir(backupDir)).filter((n) => BACKUP_NAME.test(n)).sort().reverse().slice(keep)) {
      await rm(path.join(backupDir, old));
      console.log(`Removed old backup: ${old}`);
    }
    if (b.problems.length) console.error(`The backup is complete except for these files. Look at them now; an older backup may still hold them:\n${b.problems.map((p) => `  - ${p}`).join("\n")}`);
    if (b.problems.length || result.copy?.error) process.exitCode = 3;
  } catch (e) {
    result.error = text(e);
    throw e;
  } finally {
    await writeLastRun(backupDir, result);
  }
}

main().catch((e) => { console.error(`Backup failed: ${text(e)}`); process.exit(1); });
