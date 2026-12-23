import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { backupRecipients, backupTime } from "@/server/files/backup-archive";
import { isCopyDestination, writeLastRun } from "@/server/files/backup-copy";
import { prisma } from "@/server/db";
import { backupDir, backupNotices, createBackup, isBackupName, listBackups } from "@/server/modules/settings/backup";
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
    expect(contents(b.name)).toEqual(["SHA256SUMS", "database.dump", "figures.json", `files/${g}`, `files/${k}`, `files/${logo}`].sort());
    expect(statSync(path.join(backupDir(), b.name)).mode & 0o777).toBe(0o600);
    const dir = path.join(backupDir(), "open");
    mkdirSync(dir);
    execFileSync("tar", ["-xf", path.join(backupDir(), b.name), "-C", dir]);
    expect(execFileSync("sha256sum", ["--check", "--strict", "SHA256SUMS"], { cwd: dir, encoding: "utf8" }).match(/: OK/g)).toHaveLength(5);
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
    expect(contents(c.name)).toEqual(["SHA256SUMS", "database.dump", "figures.json", `files/${k}`].sort());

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
    expect(isBackupName("dms-20261215-071121.tar.age")).toBe(true);
    expect(isBackupName("dms-20261215-071121.tar.age.x")).toBe(false);
    expect(isBackupName("../.env")).toBe(false);
    expect(isBackupName("dms-20261215-071121.dump/../../x")).toBe(false);
  });
});

describe("encryption, the copy away from the server and the warnings (Phase 6 Step 6)", () => {
  const box = mkdtempSync(path.join(tmpdir(), "dms-copy-")), key = path.join(box, "test.key"), place = path.join(box, "place");
  execFileSync("age-keygen", ["-o", key], { stdio: "pipe" });
  const recipient = execFileSync("age-keygen", ["-y", key], { encoding: "utf8" }).trim();
  const nightly = (env: Record<string, string>) => spawnSync("bash", ["scripts/backup.sh"], { env: { ...process.env, BACKUP_KEEP: "14", BACKUP_RECIPIENT: recipient, BACKUP_COPY_TO: place, ...env }, encoding: "utf8" });
  const lastRun = () => JSON.parse(readFileSync(path.join(backupDir(), "last-run.json"), "utf8"));
  beforeAll(async () => { await freshDb(); });
  afterEach(() => { delete process.env.BACKUP_RECIPIENT; delete process.env.BACKUP_COPY_TO; });

  it("takes only public keys, and a wrong one stops the backup", async () => {
    expect(backupRecipients("")).toEqual([]);
    expect(backupRecipients(` ${recipient} , ${recipient}`)).toEqual([recipient, recipient]);
    expect(() => backupRecipients("age1abc")).toThrow("must be a public key");
    expect(() => backupRecipients(`${recipient},--output=/tmp/x`)).toThrow("must be a public key");
    const secret = /AGE-SECRET-KEY-\S+/.exec(readFileSync(key, "utf8"))![0];
    expect(() => backupRecipients(secret)).toThrow("holds a secret key");
    const r = nightly({ BACKUP_RECIPIENT: secret });
    expect([r.status, (r.stdout + r.stderr).includes(secret)]).toEqual([1, false]);
    expect(lastRun().error).toContain("holds a secret key");
  });

  it("encrypts every backup, sends all that are missing, never overwrites one, and removes only copies past their time", async () => {
    await rm(backupDir(), { recursive: true, force: true });
    // Made in the application: encrypted too. The key opens it; the readable archive is not left behind.
    process.env.BACKUP_RECIPIENT = recipient;
    const a = await createBackup((await superAdmin()).auth, meta);
    expect(a.name).toMatch(/\.tar\.age$/);
    const file = path.join(backupDir(), a.name);
    expect(readFileSync(file).subarray(0, 21).toString()).toBe("age-encryption.org/v1");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(backupDir())).toEqual([a.name]);
    execFileSync("age", ["-d", "-i", key, "-o", path.join(box, "open.tar"), file]);
    expect(execFileSync("tar", ["-tf", path.join(box, "open.tar")], { encoding: "utf8" })).toContain("figures.json");
    await new Promise((r) => setTimeout(r, 1100));

    // The place cannot be reached: the backup is made, exit code 3, and the reason is kept for the screen.
    writeFileSync(path.join(box, "blocked"), "");
    const failed = nightly({ BACKUP_COPY_TO: path.join(box, "blocked", "x") });
    expect(failed.status, failed.stderr).toBe(3);
    expect(lastRun()).toMatchObject({ error: null, copy: { lastOk: null } });
    expect(lastRun().copy.error).toBeTruthy();
    await new Promise((r) => setTimeout(r, 1100));

    // The next night: all three arrive. Of the old copies only the one past 365 days goes, and nothing that is not a backup.
    mkdirSync(place);
    const day = (n: number) => `dms-${new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "")}-000000.tar.age`;
    for (const n of [day(370), day(300), "other-file.txt"]) writeFileSync(path.join(place, n), "x");
    writeFileSync(path.join(backupDir(), "dms-20200101-000000.dump"), "not encrypted: stays here");
    const ok = nightly({});
    expect(ok.status, ok.stderr).toBe(0);
    const here = readdirSync(backupDir()).filter((n) => n.endsWith(".age"));
    expect(here).toHaveLength(3);
    expect(readdirSync(place).sort()).toEqual([...here, day(300), "other-file.txt"].sort());
    expect(lastRun().copy).toMatchObject({ error: null, lastOk: expect.any(String) });

    // A copy that was changed there is reported, not overwritten, and then nothing is removed.
    const sent = path.join(place, here[0]), size = statSync(sent).size;
    writeFileSync(sent, Buffer.alloc(size));
    writeFileSync(path.join(place, day(371)), "x");
    await new Promise((r) => setTimeout(r, 1100));
    const changed = nightly({});
    expect(changed.status).toBe(3);
    expect(readFileSync(sent).equals(Buffer.alloc(size))).toBe(true);
    expect(readdirSync(place)).toContain(day(371));
    expect(lastRun().copy.lastOk).not.toBeNull();
  }, 90_000);

  it("never sends an unencrypted backup away", async () => {
    const before = readdirSync(place);
    const r = nightly({ BACKUP_RECIPIENT: "" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("only encrypted backups may leave the server");
    expect(readdirSync(place)).toEqual(before);
  });

  it("takes no settings, and so no password, inside the destination", () => {
    for (const ok of [place, "offsite:dms-backups", "offsite:"]) expect(isCopyDestination(ok), ok).toBe(true);
    for (const bad of [":sftp,host=h,pass=TopSecret:x", "offsite,pass=TopSecret:x", "--config=/tmp/x", "relative/folder"]) expect(isCopyDestination(bad), bad).toBe(false);
    const r = nightly({ BACKUP_COPY_TO: ":sftp,host=h,pass=TopSecret:x" });
    expect([r.status, (r.stdout + r.stderr + JSON.stringify(lastRun())).includes("TopSecret")]).toEqual([1, false]);
  });

  it("warns on the screen: no backup, older than 26 hours, a failed night, missing files, a copy that is not up to date", async () => {
    await rm(backupDir(), { recursive: true, force: true });
    const warnings = async (now?: Date) => (await backupNotices(now)).filter((n) => n.tone === "warning").map((n) => n.text);
    expect(await warnings()).toEqual(["There is no backup yet."]);
    expect((await backupNotices()).filter((n) => n.tone === "info")).toHaveLength(2); // no place for copies, not encrypted
    process.env.BACKUP_RECIPIENT = recipient;
    const b = await createBackup((await superAdmin()).auth, meta), at = backupTime(b.name)!.getTime(), h = 3600_000;
    expect(await warnings(new Date(at + 26 * h))).toEqual([]);
    expect(await warnings(new Date(at + 26 * h + 1000))).toEqual([expect.stringContaining("older than 26 hours")]);

    process.env.BACKUP_COPY_TO = place;
    const now = new Date(at + h), run = { at: new Date(at).toISOString(), error: null, problems: [] };
    expect(await warnings(now)).toEqual([expect.stringContaining("not up to date (last one: none)")]);
    await writeLastRun(backupDir(), { ...run, copy: { error: null, lastOk: new Date(at).toISOString() } });
    expect(await backupNotices(now)).toEqual([]);
    await writeLastRun(backupDir(), { ...run, copy: { error: null, lastOk: new Date(at - 26 * h).toISOString() } });
    expect(await warnings(now)).toHaveLength(1);
    await writeLastRun(backupDir(), { ...run, copy: { error: "rclone: no route", lastOk: new Date(at).toISOString() } });
    expect(await warnings(now)).toEqual([expect.stringContaining("rclone: no route")]);
    await writeLastRun(backupDir(), { ...run, error: "disk full", problems: ["company logo: the file is missing"], copy: { error: null, lastOk: new Date(at).toISOString() } });
    expect(await warnings(now)).toEqual([expect.stringContaining("disk full"), expect.stringContaining("company logo: the file is missing")]);
    rmSync(box, { recursive: true });
  });
});
