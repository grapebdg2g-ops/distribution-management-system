import { execSync } from "node:child_process";
import { config } from "dotenv";
import pg from "pg";
import { registerWriteKey } from "../prisma/seed/write-key";
import { grantAppRole } from "../prisma/seed/app-role";
import { testWriteKey } from "./test-write-key";
import { appUrl } from "./app-url";

/** Recreate the test database schema from migrations once per test run. */
export default async function setup() {
  config({ quiet: true });
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL must be set");
  if (url === process.env.DATABASE_URL) throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL");
  if (!/test/i.test(new URL(url).pathname)) throw new Error("Refusing to wipe a database whose name does not contain 'test'");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
  await client.end();
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: url, DATABASE_OWNER_URL: url }, stdio: "pipe" });
  // The application's write key (migration 20261219001100): approval and audit writes need it.
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    await registerWriteKey(async (sql) => (await db.query(sql)).rows, testWriteKey(), undefined);
    await grantAppRole(async (sql) => (await db.query(sql)).rows, decodeURIComponent(new URL(appUrl(url)).username));
  } finally {
    await db.end();
  }
}
