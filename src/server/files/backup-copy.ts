/**
 * The copy of the nightly backups away from the server (Phase 6 Step 6, OD-49), and the record of the last night's run.
 * The place is any destination of `rclone`: cloud storage, another computer over SFTP, or a mounted disk. Only encrypted backups leave.
 */
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { backupTime, run } from "./backup-archive";

/** A place set up in rclone, or a folder. `:sftp,pass=…:` and `name,option=…:` carry settings, so they are refused. */
export const isCopyDestination = (to: string) => /^(?:\/|[A-Za-z0-9_][A-Za-z0-9_ .+@-]*:)/.test(to);

const COPIED = "/dms-*.tar.age";
const COPY_NAME = /^dms-\d{8}-\d{6}\.tar\.age$/;
/** One attempt can be long on an office line. */
const COPY_TIMEOUT_MS = 6 * 3600_000;

/**
 * Sends every encrypted backup that is not there yet (so a night without a connection is made up for), compares all of them with the
 * originals, and only then removes copies older than `days`. A copy that exists is never overwritten.
 */
export async function copyBackups(o: { backupDir: string; to: string; days: number; now?: Date }): Promise<{ removed: string[] }> {
  const filter = ["--include", COPIED];
  await run("rclone", ["copy", o.backupDir, o.to, ...filter, "--size-only", "--immutable"], { timeoutMs: COPY_TIMEOUT_MS });
  await run("rclone", ["check", o.backupDir, o.to, ...filter, "--one-way"], { timeoutMs: COPY_TIMEOUT_MS });
  const limit = (o.now ?? new Date()).getTime() - o.days * 86_400_000;
  const names = (await run("rclone", ["lsf", "--files-only", o.to], {})).split("\n").filter((n) => COPY_NAME.test(n));
  const removed = names.filter((n) => backupTime(n)!.getTime() < limit).sort();
  for (const n of removed) await run("rclone", ["deletefile", `${o.to.replace(/\/$/, "")}${o.to.endsWith(":") ? "" : "/"}${n}`], {});
  return { removed };
}

/** What scripts/backup.sh did last. Kept next to the backups; the backup screen reads it. */
export interface LastRun {
  at: string;
  error: string | null;
  problems: string[];
  /** null: no place for copies is set. */
  copy: { error: string | null; lastOk: string | null } | null;
}
const FILE = "last-run.json";

export async function readLastRun(backupDir: string): Promise<LastRun | null> {
  try { return JSON.parse(await readFile(path.join(/*turbopackIgnore: true*/ backupDir, FILE), "utf8")) as LastRun; } catch { return null; }
}
export async function writeLastRun(backupDir: string, r: LastRun) {
  const file = path.join(backupDir, FILE);
  await writeFile(`${file}.new`, JSON.stringify(r, null, 2), { mode: 0o600 });
  await rename(`${file}.new`, file);
}
