import { beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/server/db";
import { backupDir, createBackup, isBackupName, listBackups } from "@/server/modules/settings/backup";
import { GET as DOWNLOAD } from "@/app/api/v1/backups/[name]/route";
import { addAttachment, removeAttachment } from "@/server/modules/attachments/service";
import { createPurchase } from "@/server/modules/purchases/service";
import { updateLogo } from "@/server/modules/settings/service";
import { PDF, PNG } from "../files";
import { freshDb, makeProduct, meta, superAdmin } from "../helpers";
import { ctx, req } from "../http";

const UPLOADS = path.resolve(process.env.UPLOAD_DIR!);
const contents = (name: string) => execFileSync("tar", ["-tf", path.join(backupDir(), name)], { encoding: "utf8" }).trim().split("\n").filter((n) => !n.endsWith("/")).sort();

beforeAll(async () => {
  await freshDb();
  await rm(backupDir(), { recursive: true, force: true });
  await rm(UPLOADS, { recursive: true, force: true });
});

describe("database backup", () => {
  it("lists nothing when no backup exists", async () => {
    expect(await listBackups()).toEqual([]);
  });

  it("creates a pg_dump archive, lists it with size and time, and audits it", async () => {
    const sa = await superAdmin();
    const b = await createBackup(sa.auth, meta);
    expect(isBackupName(b.name)).toBe(true);
    expect(b.sizeBytes).toBeGreaterThan(1000);

    const list = await listBackups();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: b.name, sizeBytes: b.sizeBytes });
    expect(Number.isNaN(Date.parse(list[0].createdAt))).toBe(false);

    const log = await prisma.auditLog.findFirst({ where: { action: "BACKUP", entityId: b.name } });
    expect(log?.userId).toBe(sa.user.id);
  });

  it("holds the database, the attachments and the logo with their checksums, and nothing that no record names", async () => {
    const sa = await superAdmin();
    const supplier = await prisma.supplier.create({ data: { code: "S1", companyName: "Karim", mobile: "01711111111" } });
    const p = await createPurchase(sa.auth, { date: "2026-12-01", supplierId: supplier.id, items: [{ productId: (await makeProduct()).id, qty: "1", rate: "1" }] }, meta);
    const [kept, gone] = [await addAttachment(sa.auth, "PURCHASE", p.id, { name: "a.pdf", bytes: PDF }, meta), await addAttachment(sa.auth, "PURCHASE", p.id, { name: "b.pdf", bytes: PDF }, meta)];
    await updateLogo(sa.auth, PNG, meta);
    writeFileSync(path.join(UPLOADS, "attachments", "stray.pdf"), PDF);
    const logo = (await prisma.company.findFirstOrThrow()).logoPath!;
    const file = async (id: string) => (await prisma.attachment.findUniqueOrThrow({ where: { id } })).storagePath;
    const [k, g] = [await file(kept.id), await file(gone.id)];
    await new Promise((r) => setTimeout(r, 1100)); // names have seconds

    const b = await createBackup(sa.auth, meta);
    expect(b).toMatchObject({ files: 3, problems: [] });
    expect(contents(b.name)).toEqual(["SHA256SUMS", "database.dump", `files/${g}`, `files/${k}`, `files/${logo}`].sort());
    expect(statSync(path.join(backupDir(), b.name)).mode & 0o777).toBe(0o600);
    const dir = path.join(backupDir(), "open");
    mkdirSync(dir);
    execFileSync("tar", ["-xf", path.join(backupDir(), b.name), "-C", dir]);
    expect(execFileSync("sha256sum", ["--check", "--strict", "SHA256SUMS"], { cwd: dir, encoding: "utf8" }).match(/: OK/g)).toHaveLength(4);
    rmSync(dir, { recursive: true });
    expect(readdirSync(backupDir()).filter((n) => n.startsWith("."))).toEqual([]); // nothing half-made is left

    // The download is the same file.
    const res = await DOWNLOAD(req(`/api/v1/backups/${b.name}`, sa), ctx({ name: b.name }));
    expect((await res.arrayBuffer()).byteLength).toBe(b.sizeBytes);
    expect(res.headers.get("content-length")).toBe(String(b.sizeBytes));

    // A missing and a changed file: the rest is saved, and the backup says what is wrong.
    await removeAttachment(sa.auth, gone.id, meta);
    rmSync(path.join(UPLOADS, logo));
    writeFileSync(path.join(UPLOADS, k), "changed");
    await new Promise((r) => setTimeout(r, 1100));
    const c = await createBackup(sa.auth, meta);
    expect(c.problems).toEqual([`attachment ${kept.id} (PURCHASE ${p.id}): the file was changed after it was added`, "company logo: the file is missing"]);
    expect(contents(c.name)).toEqual(["SHA256SUMS", "database.dump", `files/${k}`].sort());

    // scripts/backup.sh: the same archive, settings from the environment, retention over old and new names, exit code 3.
    writeFileSync(path.join(backupDir(), "dms-20200101-000000.dump"), "old");
    writeFileSync(path.join(backupDir(), "not-a-backup.txt"), "keep me");
    await new Promise((r) => setTimeout(r, 1100));
    const run = spawnSync("bash", ["scripts/backup.sh"], { env: { ...process.env, BACKUP_KEEP: "2" }, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(3);
    expect(run.stdout).toContain("Removed old backup: dms-20200101-000000.dump");
    expect(run.stderr).toContain("company logo: the file is missing");
    const left = (await listBackups()).map((x) => x.name);
    expect(left).toHaveLength(2);
    expect(left).toContain(c.name);
    expect(readdirSync(backupDir())).toContain("not-a-backup.txt");
    const failed = spawnSync("bash", ["scripts/backup.sh"], { env: { ...process.env, DATABASE_URL: "postgresql://nobody:x@localhost:1/none" }, encoding: "utf8" });
    expect([failed.status, (await listBackups()).length]).toEqual([1, 2]);
  }, 60_000);

  it("only accepts generated backup file names (no path tricks)", () => {
    expect(isBackupName("dms-20261215-071121.dump")).toBe(true);
    expect(isBackupName("dms-20261215-071121.tar")).toBe(true);
    expect(isBackupName("../.env")).toBe(false);
    expect(isBackupName("dms-20261215-071121.dump/../../x")).toBe(false);
  });
});
