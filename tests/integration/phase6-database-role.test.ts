/**
 * Phase 6 Step 1 (docs/PHASE6_PLAN.md §3, OD-42): the application's database role only reads and writes rows; it cannot
 * switch the protection off, and a temporary table cannot mislead a guard.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { prisma } from "@/server/db";
import { APPEND_ONLY_TABLES, DELETE_TABLES, grantAppRole, READ_ONLY_TABLES } from "../../prisma/seed/app-role";
import { INSTALLATION_CHECKS, runChecks } from "../../scripts/verify-ledgers";
import { freshDb } from "../helpers";
import { ownerDb } from "../owner-db";

const app = process.env.DATABASE_URL!;
const owner = process.env.DATABASE_OWNER_URL!;
const role = decodeURIComponent(new URL(app).username);
const roleCheck = async (url = app) => (await runChecks(url)).find((r) => r.name === INSTALLATION_CHECKS[0].name)!;
const grant = () => ownerDb.$transaction((tx) => grantAppRole((sql) => tx.$queryRawUnsafe(sql), role));

/** One connection of the application's role, so that session state (temporary tables, settings) is kept. */
async function session<T>(fn: (c: pg.Client) => Promise<T>, url = app): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

beforeAll(async () => { await freshDb(); });

describe("the application's role", () => {
  it("is another role than the owner, and the application is connected with it", async () => {
    const [{ me }] = await prisma.$queryRaw<{ me: string }[]>`SELECT current_user::text AS me`;
    expect(me).toBe(role);
    expect(role).not.toBe(decodeURIComponent(new URL(owner).username));
  });

  it.each([
    [`ALTER TABLE "journal_entry_lines" DISABLE TRIGGER ALL`, /must be owner/],
    [`DROP TRIGGER "je_guard" ON "journal_entries"`, /must be owner/],
    [`CREATE OR REPLACE FUNCTION dms_app_key_hash() RETURNS TEXT AS $$ SELECT 'x'::text $$ LANGUAGE sql`, /permission denied for schema/],
    [`ALTER FUNCTION dms_app_attested() RESET search_path`, /must be owner/],
    [`DROP TABLE "units"`, /must be owner/],
    [`CREATE TABLE "x" (i int)`, /permission denied for schema/],
    [`CREATE SCHEMA "x"`, /permission denied for database/],
    [`CREATE TEMP TABLE "salary_sheets" (i int)`, /permission denied to create temporary tables/],
    [`SET session_replication_role = replica`, /permission denied/],
    [`TRUNCATE "rate_limits"`, /permission denied/],
    [`DELETE FROM "audit_logs"`, /permission denied/],
    [`UPDATE "audit_logs" SET "action" = 'X'`, /permission denied/],
    [`DELETE FROM "journal_entries"`, /permission denied/],
    [`UPDATE "journal_entry_lines" SET "debit" = 1`, /permission denied/],
    [`DELETE FROM "stock_movements"`, /permission denied/],
    [`DELETE FROM "approval_requests"`, /permission denied/],
    [`DELETE FROM "_prisma_migrations"`, /permission denied/],
    [`SELECT setval('product_code_seq', 1)`, /permission denied/],
  ])("cannot run %s", async (sql, message) => {
    await expect(session((c) => c.query(sql))).rejects.toThrow(message);
  });

  it("cannot give itself a right", async () => {
    // PostgreSQL answers with a warning only, so look at the right itself.
    const right = `SELECT has_table_privilege('audit_logs', 'DELETE') AS v`;
    expect(await session(async (c) => { await c.query(`GRANT DELETE ON "audit_logs" TO CURRENT_USER`); return (await c.query(right)).rows[0].v; })).toBe(false);
  });

  it("has DELETE on exactly the tables the application deletes from", () => {
    // Every prisma delete in the source, by its table name; a new one needs a deliberate entry in DELETE_TABLES.
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      return e.isDirectory() ? (p.endsWith("generated") ? [] : files(p)) : /\.tsx?$/.test(p) ? [p] : [];
    });
    const source = files("src").map((f) => readFileSync(f, "utf8")).join("\n");
    const models = [...readFileSync("prisma/schema.prisma", "utf8").matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)];
    const tableOf = new Map(models.map(([, name, body]) => [name[0].toLowerCase() + name.slice(1), /@@map\("(\w+)"\)/.exec(body)![1]]));
    const used = new Set([...source.matchAll(/\b(\w+)\.delete(?:Many)?\(/g)].map((m) => tableOf.get(m[1])).filter((t): t is string => !!t));
    expect(source).not.toMatch(/DELETE FROM/);
    expect([...DELETE_TABLES].sort()).toEqual([...used].sort());
  });
});

describe("temporary tables", () => {
  it("do not mislead a guard, even for a role that may create them", async () => {
    // As the owner, who may create temporary tables. The approval limit is read by many guards.
    await session(async (c) => {
      const v = async (q: string) => (await c.query(q)).rows[0].v as string;
      await c.query("BEGIN");
      await c.query(`CREATE TEMP TABLE "system_settings" (LIKE public."system_settings")`);
      await c.query(`INSERT INTO pg_temp."system_settings" SELECT (jsonb_populate_record(NULL::public."system_settings", '{"key": "posting.journalApprovalThreshold", "value": "987654321", "group": "posting", "updatedAt": "2026-01-01"}')).*`);
      expect(Number(await v(`SELECT dms_approval_threshold()::text AS v`))).toBe(50000);
      // The same trick works on a function without the fixed path, so this test does see the hole it closes.
      await c.query(`ALTER FUNCTION dms_approval_threshold() RESET search_path`);
      expect(Number(await v(`SELECT dms_approval_threshold()::text AS v`))).toBe(987654321);
      await c.query("ROLLBACK");
    }, owner);
  });

  it("every function has the fixed search path, the write key's too after it is registered again", async () => {
    const open = await ownerDb.$queryRaw<{ f: string }[]>`SELECT p.oid::regprocedure::text AS f FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND NOT ('search_path=public, pg_temp' = ANY (COALESCE(p.proconfig, '{}')))`;
    expect(open).toEqual([]);
  });
});

describe("npm run db:grant", () => {
  const run = (env: Record<string, string>) => {
    const r = spawnSync("npx", ["tsx", "scripts/db-grant.ts"], { env: { ...process.env, ...env }, encoding: "utf8" });
    return { status: r.status, out: r.stdout + r.stderr };
  };

  it("can be repeated and takes back whatever is too much", async () => {
    await ownerDb.$executeRawUnsafe(`GRANT DELETE, TRUNCATE ON "audit_logs" TO "${role}"`);
    expect((await roleCheck()).problems).toEqual([`the role ${role} has more rights on audit_logs than it needs: run npm run db:grant`]);
    expect(run({}).out).toContain(`Rights of the application's role ${role} are set.`);
    expect(await roleCheck()).toMatchObject({ ok: true, problems: [] });
  }, 60_000);

  it("refuses the owner's own role, an unknown role and two different databases, and changes nothing", async () => {
    const same = run({ DATABASE_URL: owner });
    expect([same.status, same.out]).toEqual([1, expect.stringContaining("still uses the role that owns the tables")]);
    const u = new URL(app); u.username = "nobody_here";
    expect(run({ DATABASE_URL: u.toString() }).out).toContain("does not exist");
    const other = new URL(app); other.pathname = "/another_db";
    expect(run({ DATABASE_URL: other.toString() }).out).toContain("name different databases");
    expect((await roleCheck()).ok).toBe(true);
  }, 60_000);

  it("does not print a password", () => {
    const password = decodeURIComponent(new URL(owner).password);
    if (password) expect(run({ DATABASE_URL: owner }).out).not.toContain(password);
  }, 30_000);
});

describe("db:verify", () => {
  it("reports the owner's role, temporary tables, and a function without the fixed path", async () => {
    expect((await roleCheck(owner)).problems[0]).toMatch(/owns the tables or has administrator rights/);
    const db = new URL(owner).pathname.slice(1);
    try {
      await ownerDb.$executeRawUnsafe(`GRANT TEMPORARY ON DATABASE "${db}" TO PUBLIC`);
      await ownerDb.$executeRawUnsafe(`ALTER FUNCTION dms_app_attested() RESET search_path`);
      expect((await roleCheck()).problems).toEqual(["the function dms_app_attested() has no fixed search path", `the role ${role} may create temporary tables or schemas: run npm run db:grant`]);
    } finally {
      await ownerDb.$executeRawUnsafe(`ALTER FUNCTION dms_app_attested() SET search_path = public, pg_temp`);
      await grant();
    }
    expect((await roleCheck()).ok).toBe(true);
  });

  it("the lists name real tables, each once", async () => {
    const all = [...DELETE_TABLES, ...APPEND_ONLY_TABLES, ...READ_ONLY_TABLES];
    expect(new Set(all).size).toBe(all.length);
  });
});
