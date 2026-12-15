/**
 * Ledger integrity check (read-only).  Run: npm run db:verify
 *
 * Re-derives every control figure from the immutable journal lines and stock
 * movements and compares them with the header totals and the inventory table.
 * Exits with code 1 when any check fails, so it can run from cron or CI.
 * Uses DATABASE_URL (or the first CLI argument as a connection string).
 */
import "dotenv/config";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

type Check = { name: string; sql: string; describe: (row: Record<string, unknown>) => string };

export const CHECKS: Check[] = [
  {
    name: "Every journal entry balances and matches its header totals",
    sql: `SELECT e."entryNo", e."totalDebit"::text td, e."totalCredit"::text tc,
                 COALESCE(SUM(l."debit"),0)::text ld, COALESCE(SUM(l."credit"),0)::text lc
          FROM "journal_entries" e LEFT JOIN "journal_entry_lines" l ON l."journalEntryId" = e."id"
          GROUP BY e."id"
          HAVING e."totalDebit" <> e."totalCredit"
              OR COALESCE(SUM(l."debit"),0) <> COALESCE(SUM(l."credit"),0)
              OR COALESCE(SUM(l."debit"),0) <> e."totalDebit"
              OR COUNT(l."id") < 2`,
    describe: (r) => `${r.entryNo}: header Dr ${r.td} / Cr ${r.tc}, lines Dr ${r.ld} / Cr ${r.lc}`,
  },
  {
    name: "Trial balance: total debits equal total credits",
    sql: `SELECT SUM("debit")::text dr, SUM("credit")::text cr FROM "journal_entry_lines"
          HAVING COALESCE(SUM("debit"),0) <> COALESCE(SUM("credit"),0)`,
    describe: (r) => `Σ debit ${r.dr} ≠ Σ credit ${r.cr}`,
  },
  {
    name: "No postings to group (header) accounts",
    sql: `SELECT e."entryNo", c."code", c."name" FROM "journal_entry_lines" l
          JOIN "chart_of_accounts" c ON c."id" = l."accountId"
          JOIN "journal_entries" e ON e."id" = l."journalEntryId" WHERE c."isGroup"`,
    describe: (r) => `${r.entryNo} posts to group account ${r.code} ${r.name}`,
  },
  {
    name: "Control-account lines name their party (AR→customer, AP→supplier, SR/commission→rep)",
    sql: `SELECT e."entryNo", c."systemKey" FROM "journal_entry_lines" l
          JOIN "chart_of_accounts" c ON c."id" = l."accountId"
          JOIN "journal_entries" e ON e."id" = l."journalEntryId"
          WHERE (c."systemKey" = 'AR' AND l."customerId" IS NULL)
             OR (c."systemKey" = 'AP' AND l."supplierId" IS NULL)
             OR (c."systemKey" IN ('SR_RECEIVABLE','COMMISSION_PAYABLE') AND l."salesRepId" IS NULL)`,
    describe: (r) => `${r.entryNo}: ${r.systemKey} line without a party`,
  },
  {
    name: "Every REVERSED entry has exactly one reversal entry",
    sql: `SELECT e."entryNo" FROM "journal_entries" e
          LEFT JOIN "journal_entries" r ON r."reversalOfId" = e."id"
          WHERE e."status" = 'REVERSED' AND r."id" IS NULL`,
    describe: (r) => `${r.entryNo} is REVERSED but no reversing entry exists`,
  },
  {
    name: "Inventory quantity equals the sum of stock movements",
    sql: `WITH m AS (SELECT "warehouseId", "productId", SUM("qty") q FROM "stock_movements" GROUP BY 1, 2)
          SELECT COALESCE(p."sku", p."name") sku, COALESCE(i."qtyOnHand",0)::text inv, COALESCE(m.q,0)::text mov
          FROM m FULL JOIN "inventory" i ON i."warehouseId" = m."warehouseId" AND i."productId" = m."productId"
          JOIN "products" p ON p."id" = COALESCE(i."productId", m."productId")
          WHERE COALESCE(i."qtyOnHand",0) <> COALESCE(m.q,0)`,
    describe: (r) => `${r.sku}: inventory ${r.inv} ≠ movements ${r.mov}`,
  },
  {
    name: "Inventory GL balance equals the value of stock movements",
    sql: `SELECT gl::text, sm::text FROM (
            SELECT (SELECT COALESCE(SUM(l."debit" - l."credit"),0) FROM "journal_entry_lines" l
                      JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE c."systemKey" = 'INVENTORY') gl,
                   (SELECT COALESCE(SUM("totalCost"),0) FROM "stock_movements") sm) x
          WHERE gl <> sm`,
    describe: (r) => `Inventory account ${r.gl} ≠ Σ stock movement value ${r.sm}`,
  },
  {
    name: "Stock valuation (qty × average cost) is within rounding of the movement value",
    sql: `SELECT v::text, sm::text FROM (
            SELECT (SELECT COALESCE(SUM(ROUND("qtyOnHand" * "avgCost", 2)),0) FROM "inventory") v,
                   (SELECT COALESCE(SUM("totalCost"),0) FROM "stock_movements") sm,
                   (SELECT COUNT(*) FROM "inventory") n) x
          WHERE ABS(v - sm) > GREATEST(0.01 * n, 0.01)`,
    describe: (r) => `Σ qty × avg cost ${r.v} vs Σ movement value ${r.sm}`,
  },
];

export type CheckResult = { name: string; ok: boolean; problems: string[] };

/** Runs every check in one read-only, consistent snapshot. */
export async function runChecks(connectionString: string): Promise<CheckResult[]> {
  const db = new Client({ connectionString });
  await db.connect();
  try {
    await db.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const results: CheckResult[] = [];
    for (const c of CHECKS) {
      const { rows } = await db.query(c.sql);
      results.push({ name: c.name, ok: rows.length === 0, problems: rows.map(c.describe) });
    }
    await db.query("COMMIT");
    return results;
  } finally {
    await db.end();
  }
}

async function main() {
  const url = process.argv[2] ?? process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const results = await runChecks(url);
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}`);
    for (const p of r.problems.slice(0, 20)) console.log(`        - ${p}`);
    if (r.problems.length > 20) console.log(`        … and ${r.problems.length - 20} more`);
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n${failed} check(s) failed.` : `\nAll ${results.length} checks passed.`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(2);
  });
}
