import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { testWriteKey } from "../test-write-key";
import { appUrl } from "../app-url";
import { PDF } from "../files";

/**
 * scripts/restore.sh (Phase 5 Step 10b): a backup made by Phase 4 (its 23 migrations) is restored with the current
 * scripts: migrations, then the seed, then all ledger checks pass. A backup of the current version is restored as it was saved.
 */
const base = process.env.TEST_DATABASE_URL!;
const name = `${new URL(base).pathname.slice(1)}_restore`;
const url = base.replace(/\/[^/?]+(\?|$)/, `/${name}$1`);
const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: appUrl(url), DATABASE_OWNER_URL: url, DMS_DB_WRITE_KEY: testWriteKey(url), SEED_ADMIN_PASSWORD: "TestOnly-Seed-2026" };
const dir = mkdtempSync(path.join(tmpdir(), "dms-restore-"));

async function sql(connectionString: string, ...statements: string[]) {
  const c = new pg.Client({ connectionString });
  await c.connect();
  try {
    let rows: Record<string, unknown>[] = [];
    for (const s of statements) rows = (await c.query(s)).rows;
    return rows;
  } finally { await c.end(); }
}
const admin = base.replace(/\/[^/?]+(\?|$)/, "/postgres$1");
const dump = (file: string) => execFileSync("pg_dump", ["--format=custom", "--no-owner", "--file", file, "--dbname", url], { stdio: "pipe" });
const restore = (file: string, ...more: string[]) => spawnSync("bash", ["scripts/restore.sh", file, "--yes", ...more], { env, encoding: "utf8" });

describe("restore.sh", () => {
  beforeAll(async () => { await sql(admin, `DROP DATABASE IF EXISTS "${name}"`, `CREATE DATABASE "${name}"`); });
  afterAll(async () => { rmSync(dir, { recursive: true, force: true }); await sql(admin, `DROP DATABASE IF EXISTS "${name}"`); });

  it("a Phase 4 backup is migrated, seeded and verified; a backup of this version is not changed", async () => {
    // The Phase 4 schema: this repository's migrations up to 20261219001100.
    cpSync("prisma", path.join(dir, "prisma"), { recursive: true });
    for (const m of readdirSync(path.join(dir, "prisma/migrations"))) if (/^\d/.test(m) && m > "20261220") rmSync(path.join(dir, "prisma/migrations", m), { recursive: true });
    writeFileSync(path.join(dir, "prisma.config.mjs"), `export default { schema: "prisma/schema.prisma", migrations: { path: "prisma/migrations" }, datasource: { url: process.env.DATABASE_OWNER_URL } };`);
    execFileSync("npx", ["prisma", "migrate", "deploy", "--config", path.join(dir, "prisma.config.mjs")], { env, stdio: "pipe" });
    expect((await sql(url, `SELECT count(*)::int AS n FROM "_prisma_migrations"`))[0].n).toBe(23);
    const old = path.join(dir, "phase4.dump");
    dump(old);

    const r = restore(old);
    expect(r.stdout + r.stderr).toContain("The backup is from an older version");
    expect(r.stdout + r.stderr).toMatch(/All \d+ checks passed/);
    expect(r.status).toBe(0);

    // The current version: a row the seed would put back stays as the backup has it.
    await sql(url, `DELETE FROM "role_permissions" WHERE ctid = (SELECT min(ctid) FROM "role_permissions")`);
    const count = async () => (await sql(url, `SELECT count(*)::int AS n FROM "role_permissions"`))[0].n;
    const saved = await count();
    const now = path.join(dir, "current.dump");
    dump(now);
    const again = restore(now);
    expect(again.stdout + again.stderr).not.toContain("older version");
    expect(again.status).toBe(0);
    expect(await count()).toBe(saved);
  }, 120_000);

  it("an archive brings the database and its files back; a damaged or foreign one changes nothing", async () => {
    const [uploads, backups] = [path.join(dir, "uploads"), path.join(dir, "backups")];
    Object.assign(env, { UPLOAD_DIR: uploads, BACKUP_DIR: backups });
    const file = `attachments/${"a".repeat(32)}.pdf`, sum = createHash("sha256").update(PDF).digest("hex");
    mkdirSync(path.join(uploads, "attachments"), { recursive: true });
    writeFileSync(path.join(uploads, file), PDF);
    // A purchase draft with one file, written with the application's key.
    await sql(url, `BEGIN; SELECT set_config('dms.write_key', '${env.DMS_DB_WRITE_KEY}', true);
      INSERT INTO "suppliers" ("id", "code", "companyName", "mobile", "updatedAt") VALUES ('s1', 'S1', 'Karim', '01711111111', now());
      INSERT INTO "purchases" ("id", "purchaseNo", "date", "supplierId", "warehouseId", "subtotal", "grandTotal", "createdById", "updatedAt")
        SELECT 'p1', 'DRAFT-p1', '2026-12-01', 's1', w."id", 1, 1, u."id", now() FROM "warehouses" w, "users" u LIMIT 1;
      INSERT INTO "attachments" ("id", "entity", "entityId", "fileName", "storagePath", "mimeType", "sizeBytes", "sha256", "uploadedBy")
        SELECT 'a1', 'PURCHASE', 'p1', 'bill.pdf', '${file}', 'application/pdf', ${PDF.length}, '${sum}', "id" FROM "users" LIMIT 1; COMMIT;`);
    const made = spawnSync("bash", ["scripts/backup.sh"], { env, encoding: "utf8" });
    expect(made.status, made.stderr).toBe(0);
    const archive = path.join(backups, readdirSync(backups).find((n) => n.endsWith(".tar"))!);

    // Everything lost; a file the backup does not know stays.
    rmSync(uploads, { recursive: true });
    mkdirSync(uploads);
    writeFileSync(path.join(uploads, "other.txt"), "x");
    const rows = () => sql(url, `SELECT "id" FROM "attachments"`);
    const wipe = () => sql(url, `ALTER TABLE "attachments" DISABLE TRIGGER USER; DELETE FROM "attachments"; ALTER TABLE "attachments" ENABLE TRIGGER USER`);
    await wipe();

    const open = path.join(dir, "open");
    const repack = (name: string, change: () => void, args: string[] = ["SHA256SUMS", "database.dump", "figures.json", "files"]) => {
      rmSync(open, { recursive: true, force: true }); mkdirSync(open);
      execFileSync("tar", ["-xf", archive, "-C", open]);
      change();
      execFileSync("tar", ["-cPf", path.join(dir, name), "-C", open, ...args]);
      return path.join(dir, name);
    };
    const bad = {
      changed: repack("changed.tar", () => writeFileSync(path.join(open, "files", file), "other")),
      extra: repack("extra.tar", () => writeFileSync(path.join(open, "files", "attachments", "x.pdf"), PDF)),
      fewer: repack("fewer.tar", () => rmSync(path.join(open, "files", file))),
      link: repack("link.tar", () => { rmSync(path.join(open, "files", file)); symlinkSync("/etc/passwd", path.join(open, "files", file)); }),
      outside: repack("outside.tar", () => writeFileSync(path.join(dir, "evil.pdf"), "x"), ["SHA256SUMS", "database.dump", "figures.json", "files", "../evil.pdf"]),
      garbage: path.join(dir, "garbage.tar"),
    };
    writeFileSync(bad.garbage, "not a tar");
    for (const [what, f] of Object.entries(bad)) {
      const r = restore(f);
      expect([what, r.status]).toEqual([what, 1]);
      expect(r.stderr, what).toMatch(/Not a valid backup archive|The backup is damaged/);
      expect(readdirSync(uploads), what).toEqual(["other.txt"]);
      expect(await rows(), what).toEqual([]);
    }

    const r = restore(archive);
    expect(r.stdout + r.stderr).toMatch(/All 62 checks passed/); // the file check is one of them
    expect(r.status).toBe(0);
    expect(await rows()).toEqual([{ id: "a1" }]);
    expect(readFileSync(path.join(uploads, file)).equals(PDF)).toBe(true);
    expect(readdirSync(uploads).sort()).toEqual(["attachments", "other.txt"]);
    expect(r.stdout).toMatch(/All 17 key figures are the same[^]*Suppliers +1\n[^]*Attachments +1\n/);

    // An archive of Step 4 has no figures: restored without the comparison. Other figures than the books': an error that names them.
    const sums = (change: (s: string) => string) => writeFileSync(path.join(open, "SHA256SUMS"), change(readFileSync(path.join(open, "SHA256SUMS"), "utf8")));
    const older = restore(repack("step4.tar", () => { rmSync(path.join(open, "figures.json")); sums((s) => s.replace(/.*figures\.json\n/, "")); }, ["SHA256SUMS", "database.dump", "files"]));
    expect([older.status, older.stdout.includes("key figures")], older.stderr).toEqual([0, false]);
    const wrong = restore(repack("wrong.tar", () => {
      const f = path.join(open, "figures.json");
      writeFileSync(f, readFileSync(f, "utf8").replace('"Suppliers": "1"', '"Suppliers": "2"'));
      sums((s) => s.replace(/.*(  figures\.json)/, `${createHash("sha256").update(readFileSync(f)).digest("hex")}$1`));
    }));
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain("Suppliers: 2 in the backup, 1 now");
  }, 120_000);

  it("an encrypted archive is restored with its key only; without it, with another one, or damaged, nothing changes", async () => {
    const [key, other, backups] = [path.join(dir, "a.key"), path.join(dir, "b.key"), path.join(dir, "encrypted")];
    for (const k of [key, other]) execFileSync("age-keygen", ["-o", k], { stdio: "pipe" });
    const recipient = execFileSync("age-keygen", ["-y", key], { encoding: "utf8" }).trim();
    const made = spawnSync("bash", ["scripts/backup.sh"], { env: { ...env, BACKUP_DIR: backups, BACKUP_RECIPIENT: recipient }, encoding: "utf8" });
    expect(made.status, made.stderr).toBe(0);
    const archive = path.join(backups, readdirSync(backups).find((n) => n.endsWith(".tar.age"))!);
    const damaged = path.join(dir, "damaged.tar.age"), bytes = readFileSync(archive);
    bytes[bytes.length - 100] ^= 1;
    writeFileSync(damaged, bytes);

    await sql(url, `UPDATE "suppliers" SET "companyName" = 'Changed since'`);
    const name = async () => (await sql(url, `SELECT "companyName" AS n FROM "suppliers"`))[0].n;
    for (const [what, r, says] of [["no key", restore(archive), "This backup is encrypted"], ["other key", restore(archive, "--key", other), "could not be opened"],
      ["damaged", restore(damaged, "--key", key), "could not be opened"]] as const) {
      expect([what, r.status]).toEqual([what, 1]);
      expect(r.stderr, what).toContain(says);
      expect(await name(), what).toBe("Changed since");
      expect(readdirSync(env.UPLOAD_DIR!).filter((n) => n.startsWith(".")), what).toEqual([]);
    }
    const r = restore(archive, "--key", key);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("All 17 key figures are the same");
    expect(await name()).toBe("Karim");

    // An update runs the seed again; the first administrator's password need not stay in .env for that.
    const again = spawnSync("npx", ["tsx", "prisma/seed/index.ts"], { env: { ...env, SEED_ADMIN_PASSWORD: "" }, encoding: "utf8" });
    expect(again.status, again.stderr).toBe(0);
  }, 120_000);
});
