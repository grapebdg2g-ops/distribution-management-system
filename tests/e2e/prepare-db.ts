import { execSync } from "node:child_process";
import { config } from "dotenv";
import pg from "pg";
import { testWriteKey } from "../test-write-key";
import { appUrl } from "../app-url";

/** Fresh e2e database: create if missing, rebuild schema from migrations, seed configuration. */
async function prepare() {
  config({ quiet: true });
  const url = process.env.E2E_DATABASE_URL ?? (process.env.TEST_DATABASE_URL ?? "").replace(/dms_test(\b|$)/, "dms_e2e");
  const u = new URL(url);
  const dbName = u.pathname.slice(1);
  if (!/e2e|test/i.test(dbName)) throw new Error("Refusing to wipe a database whose name lacks 'e2e' or 'test'");
  const admin = new pg.Client({ connectionString: url.replace(`/${dbName}`, "/postgres") });
  await admin.connect();
  const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
  if (!exists.rowCount) await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
  await c.end();
  const env = { ...process.env, DATABASE_URL: appUrl(url), DATABASE_OWNER_URL: url, SEED_ADMIN_PASSWORD: "TestOnly-Seed-2026", SEED_COMPANY_NAME: "E2E Distribution Ltd", DMS_DB_WRITE_KEY: testWriteKey(url) };
  execSync("npx prisma migrate deploy", { env, stdio: "pipe" });
  execSync("npx prisma db seed", { env, stdio: "pipe" });
  execSync("npx tsx scripts/db-grant.ts", { env, stdio: "pipe" });
}
prepare().catch((e) => { console.error(e); process.exit(1); });
