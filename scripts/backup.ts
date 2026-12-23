/** Called by scripts/backup.sh: one archive with database and files, then the retention. Settings from .env. */
import "dotenv/config";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { BACKUP_NAME, writeBackup } from "../src/server/files/backup-archive";

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set (put it in .env or the environment).");
  const keep = Number(process.env.BACKUP_KEEP || 14);
  if (!Number.isInteger(keep) || keep < 1) throw new Error("BACKUP_KEEP must be a whole number, 1 or more.");
  const backupDir = path.resolve(process.env.BACKUP_DIR || "./backups");
  const b = await writeBackup({ databaseUrl: process.env.DATABASE_URL, backupDir, uploadDir: path.resolve(process.env.UPLOAD_DIR || "./storage/uploads") });
  console.log(`Backup written: ${b.file} (${(b.sizeBytes / 1048576).toFixed(1)} MB, database and ${b.files} file(s))`);
  // Names sort by time, old .dump backups included.
  for (const old of (await readdir(backupDir)).filter((n) => BACKUP_NAME.test(n)).sort().reverse().slice(keep)) {
    await rm(path.join(backupDir, old));
    console.log(`Removed old backup: ${old}`);
  }
  if (b.problems.length) {
    console.error(`The backup is complete except for these files. Look at them now; an older backup may still hold them:\n${b.problems.map((p) => `  - ${p}`).join("\n")}`);
    process.exitCode = 3;
  }
}

main().catch((e) => { console.error(`Backup failed: ${e instanceof Error ? e.message : e}`); process.exit(1); });
