/**
 * Record the SHA-256 of DMS_DB_WRITE_KEY in the database (see prisma/seed/write-key.ts).
 * Run after `prisma migrate deploy`; `npm run db:seed` runs it too.
 */
import "dotenv/config";
import pg from "pg";
import { registerWriteKey } from "../prisma/seed/write-key";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const result = await registerWriteKey(async (sql) => (await client.query(sql)).rows);
    console.log(`Database write key ${result}.`);
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
