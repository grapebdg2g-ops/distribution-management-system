import "server-only";
import { spawn } from "node:child_process";
import { mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { AppError } from "../../errors";
import { audit } from "../../audit";
import { prisma } from "../../db";
import type { AuthContext } from "../../auth/session";

export const backupDir = () => path.resolve(/*turbopackIgnore: true*/ process.env.BACKUP_DIR ?? "./backups");
const NAME_RE = /^dms-\d{8}-\d{6}\.dump$/;

export function isBackupName(name: string) {
  return NAME_RE.test(name);
}

function pgEnv() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  return {
    ...process.env,
    PGHOST: url.hostname,
    PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: url.pathname.replace(/^\//, ""),
  };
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

/** pg_dump custom format (compressed; restore with scripts/restore.sh). Credentials passed via env, never argv. */
export async function createBackup(actor: AuthContext, meta: { ip?: string | null; requestId?: string | null }) {
  await mkdir(backupDir(), { recursive: true });
  const ts = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const name = `dms-${ts}.dump`;
  const file = path.join(/*turbopackIgnore: true*/ backupDir(), name);
  await new Promise<void>((resolve, reject) => {
    const p = spawn("pg_dump", ["--format=custom", "--no-owner", "--file", file], { env: pgEnv() });
    let err = "";
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("error", (e) => reject(new AppError("INTERNAL", `pg_dump could not be started: ${e.message}. Install PostgreSQL client tools.`)));
    p.on("close", (code) => (code === 0 ? resolve() : reject(new AppError("INTERNAL", `Backup failed: ${err.trim().slice(0, 300)}`))));
  });
  const s = await stat(file);
  await audit(prisma, { userId: actor.user.id, action: "BACKUP", entity: "Database", entityId: name, after: { sizeBytes: s.size }, ...meta });
  return { name, sizeBytes: s.size, createdAt: s.mtime.toISOString() };
}
