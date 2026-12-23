import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { testWriteKey } from "../test-write-key";
import { appUrl } from "../app-url";

/**
 * scripts/restore.sh (Phase 5 Step 10b): a backup made by Phase 4 (its 23 migrations) is restored with the current
 * scripts: migrations, then the seed, then all ledger checks pass. A backup of the current version is restored as it was saved.
 */
const base = process.env.TEST_DATABASE_URL!;
const name = `${new URL(base).pathname.slice(1)}_restore`;
const url = base.replace(/\/[^/?]+(\?|$)/, `/${name}$1`);
const env = { ...process.env, DATABASE_URL: appUrl(url), DATABASE_OWNER_URL: url, DMS_DB_WRITE_KEY: testWriteKey(url), SEED_ADMIN_PASSWORD: "TestOnly-Seed-2026" };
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
const restore = (file: string) => spawnSync("bash", ["scripts/restore.sh", file, "--yes"], { env, encoding: "utf8" });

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
});
