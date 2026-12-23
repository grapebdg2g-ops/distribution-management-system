/**
 * One backup archive: database and files together (Phase 6 Step 4, H4). Used by Settings → Backup and scripts/backup.ts,
 * so both make the same archive: a tar with `database.dump` (pg_dump, custom format), `files/…` as in UPLOAD_DIR (the
 * attachments and the company logo), `figures.json` (key-figures.ts) and `SHA256SUMS` over all of it. scripts/restore.sh reads it.
 * With BACKUP_RECIPIENT the archive is encrypted with `age` (Step 6, OD-49): the server knows only the public key and cannot open it.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { keyFigures } from "./key-figures";

/** Backups of this version (.tar, encrypted .tar.age) and older ones, which hold the database only (.dump). */
export const BACKUP_NAME = /^dms-\d{8}-\d{6}\.(?:tar|tar\.age|dump)$/;

/** When a backup was made: from its name, because copying a file can change its date. */
export function backupTime(name: string): Date | null {
  const m = /^dms-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)\./.exec(name);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null;
}

/** BACKUP_RECIPIENT: one or more public keys of `age`, separated by commas; each of their secret keys opens the backup. A wrong value stops the backup. */
export function backupRecipients(raw: string | undefined = process.env.BACKUP_RECIPIENT): string[] {
  const keys = (raw ?? "").split(",").map((k) => k.trim()).filter(Boolean);
  if (keys.some((k) => /^AGE-SECRET-KEY-/i.test(k))) throw new Error("BACKUP_RECIPIENT holds a secret key. Put the public key there (age1…), and keep the secret key away from this server.");
  if (keys.some((k) => !/^age1[02-9ac-hj-np-z]{58}$/.test(k))) throw new Error("BACKUP_RECIPIENT must be a public key of age (age1…), or several separated by commas.");
  return keys;
}
const LOCK_WAIT_MS = 60_000;
const TIMEOUT_MS = 15 * 60_000;
const ATTEMPTS = 3;

export type BackupResult = { name: string; file: string; sizeBytes: number; createdAt: Date; files: number; problems: string[] };

/** The connection for the PostgreSQL programs: in the environment, never on a command line. */
function pgEnv(databaseUrl: string): NodeJS.ProcessEnv {
  const url = new URL(databaseUrl), ssl = url.searchParams.get("sslmode");
  return {
    ...process.env,
    PGHOST: url.hostname, PGPORT: url.port || "5432", PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.replace(/^\//, "")), ...(ssl ? { PGSSLMODE: ssl } : {}),
  };
}

/** Runs a program without a shell and returns its output. */
export function run(program: string, args: string[], { env = process.env, timeoutMs = TIMEOUT_MS }: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(program, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let err = "", out = "";
    p.stdout.on("data", (d) => (out += d.toString()));
    const timer = setTimeout(() => { err = `${program} did not finish within ${timeoutMs / 60000} minutes`; p.kill("SIGTERM"); }, timeoutMs);
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("error", (e) => { clearTimeout(timer); reject(new Error(`${program} could not be started: ${e.message}`)); });
    p.on("close", (code) => { clearTimeout(timer); if (code === 0) resolve(out); else reject(new Error(`${program}: ${err.trim().slice(-300) || `exit code ${code}`}`)); });
  });
}

export async function sha256OfFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

type Stored = { path: string; sha256: string | null; what: string; live: string };

/** The dump and the list of files come from one snapshot. Returns null when a file went away in between (its draft was changed). */
async function collect(databaseUrl: string, uploadDir: string, dir: string): Promise<{ sums: string[]; files: number; problems: string[] } | null> {
  const db = new Client({ connectionString: databaseUrl });
  await db.connect();
  let stored: Stored[];
  try {
    await db.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const snapshot = (await db.query("SELECT pg_export_snapshot() AS s")).rows[0].s as string;
    stored = (await db.query(`SELECT "storagePath" AS path, "sha256", 'attachment ' || "id" || ' (' || "entity" || ' ' || "entityId" || ')' AS what,
        'SELECT 1 FROM "attachments" WHERE "storagePath" = $1' AS live FROM "attachments"
      UNION ALL SELECT "logoPath", NULL, 'company logo', 'SELECT 1 FROM "company" WHERE "logoPath" = $1' FROM "company" WHERE "logoPath" IS NOT NULL ORDER BY 1`)).rows;
    // Never wait for a password prompt or forever on a table lock: fail with a clear message instead.
    await run("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", "--no-password", `--snapshot=${snapshot}`, `--lock-wait-timeout=${LOCK_WAIT_MS}`, "--file", path.join(dir, "database.dump")], { env: pgEnv(databaseUrl) });
    const figures = JSON.stringify(await keyFigures(db), null, 2) + "\n";
    await db.query("COMMIT");
    await writeFile(path.join(dir, "figures.json"), figures);

    await run("pg_restore", ["--list", path.join(dir, "database.dump")]); // readable before it counts as a backup
    const sums = [`${await sha256OfFile(path.join(dir, "database.dump"))}  database.dump`, `${await sha256OfFile(path.join(dir, "figures.json"))}  figures.json`];
    const problems: string[] = [];
    let files = 0;
    for (const f of stored) {
      const to = path.join(dir, "files", f.path);
      await mkdir(path.dirname(to), { recursive: true });
      try {
        await copyFile(path.join(uploadDir, f.path), to);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        if (!(await db.query(f.live, [f.path])).rowCount) return null;
        problems.push(`${f.what}: the file is missing`);
        continue;
      }
      const sum = await sha256OfFile(to);
      if (f.sha256 && sum !== f.sha256) problems.push(`${f.what}: the file was changed after it was added`);
      sums.push(`${sum}  files/${f.path}`);
      files += 1;
    }
    return { sums, files, problems };
  } finally {
    await db.end().catch(() => undefined);
  }
}

/**
 * Makes the archive and puts it in place only when it is complete. A file that is missing or changed does not stop the
 * backup of everything else, but it is reported (`problems`) and must be looked at.
 */
export async function writeBackup(o: { databaseUrl: string; backupDir: string; uploadDir: string; recipients?: string[] }): Promise<BackupResult> {
  await mkdir(o.backupDir, { recursive: true, mode: 0o700 });
  for (const old of (await readdir(o.backupDir)).filter((n) => n.startsWith(".partial-"))) { // left by a backup that was killed
    const p = path.join(/*turbopackIgnore: true*/ o.backupDir, old);
    if (Date.now() - (await stat(p).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs > 86_400_000) await rm(p, { recursive: true, force: true });
  }
  const name = `dms-${new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}.tar${o.recipients?.length ? ".age" : ""}`;
  const file = path.join(/*turbopackIgnore: true*/ o.backupDir, name);
  for (let attempt = 1; ; attempt += 1) {
    const dir = await mkdtemp(path.join(/*turbopackIgnore: true*/ o.backupDir, ".partial-"));
    try {
      const content = await collect(o.databaseUrl, o.uploadDir, path.join(dir));
      if (!content) {
        if (attempt >= ATTEMPTS) throw new Error("files were removed while the backup ran; try again");
        continue;
      }
      await writeFile(path.join(dir, "SHA256SUMS"), content.sums.join("\n") + "\n");
      const tmp = `${dir}.tar`;
      try {
        await run("tar", ["--create", "--file", tmp, "--directory", dir, "SHA256SUMS", "database.dump", "figures.json", ...(content.files ? ["files"] : [])]);
        await run("tar", ["--list", "--file", tmp]);
        if (o.recipients?.length) {
          await run("age", ["--encrypt", ...o.recipients.flatMap((r) => ["--recipient", r]), "--output", `${tmp}.age`, tmp]);
          await rename(`${tmp}.age`, tmp);
        }
        await chmod(tmp, 0o600);
        await rename(tmp, file);
      } finally { await rm(tmp, { force: true }); await rm(`${tmp}.age`, { force: true }); }
      const s = await stat(file);
      return { name, file, sizeBytes: s.size, createdAt: s.mtime, files: content.files, problems: content.problems };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
