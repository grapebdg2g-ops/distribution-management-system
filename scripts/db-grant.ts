/**
 * npm run db:grant — give the application's role (DATABASE_URL) exactly its rights, with the owner's connection
 * (DATABASE_OWNER_URL in .env.owner). Repeatable. Part of `npm run db:migrate` and scripts/restore.sh.
 */
import pg from "pg";
import { grantAppRole } from "../prisma/seed/app-role";
import { ownerUrl } from "./owner-env.mjs";

async function main() {
  const owner = ownerUrl();
  const app = process.env.DATABASE_URL;
  if (!app) throw new Error("DATABASE_URL is not set");
  const role = decodeURIComponent(new URL(app).username);
  const client = new pg.Client({ connectionString: owner });
  await client.connect();
  try {
    await client.query("BEGIN");
    await grantAppRole(async (sql) => (await client.query(sql)).rows, role);
    await client.query("COMMIT");
    console.log(`Rights of the application's role ${role} are set.`);
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
