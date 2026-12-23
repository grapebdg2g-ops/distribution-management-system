/** Called by scripts/restore.sh: compares the restored database with the figures saved in the backup. Exit code 1 if one differs. */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { differences, keyFigures, type KeyFigures } from "../src/server/files/key-figures";

async function main() {
  const saved = JSON.parse(readFileSync(process.argv[2], "utf8")) as KeyFigures;
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const wrong = differences(saved, await keyFigures(db));
    if (wrong.length) throw new Error(`The restored figures differ from the backup's:\n${wrong.map((w) => `  - ${w}`).join("\n")}`);
    console.log(`All ${Object.keys(saved).length} key figures are the same as when the backup was made:`);
    for (const [k, v] of Object.entries(saved)) console.log(`  ${k.padEnd(20)} ${v}`);
  } finally { await db.end(); }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
