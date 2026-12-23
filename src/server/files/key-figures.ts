/**
 * The figures by which a restored database is compared with the one that was saved (Phase 6 Step 6). They go into every backup, from
 * the same moment as its dump, and scripts/restore.sh compares them. No upgrade changes them: money, stock and numbers of documents.
 */
import type { ClientBase } from "pg";

export type KeyFigures = Record<string, string>;

const money = (what: string, from: string) => `SELECT COALESCE(SUM(${what}), 0)::numeric(20, 2)::text FROM ${from}`;
const LINES = `"journal_entry_lines" l JOIN "chart_of_accounts" a ON a."id" = l."accountId"`;
const type = (t: string) => money(`l."debit" - l."credit"`, `${LINES} WHERE a."type" = '${t}'`);
const count = (table: string) => `SELECT count(*)::text FROM "${table}"`;

const FIGURES: Record<string, string> = {
  "Journal entries": count("journal_entries"),
  "Last journal entry": `SELECT COALESCE(max("entryNo"), '-') FROM "journal_entries" WHERE "createdAt" = (SELECT max("createdAt") FROM "journal_entries")`,
  "Total debit": money(`l."debit"`, LINES),
  "Total credit": money(`l."credit"`, LINES),
  "Assets": type("ASSET"),
  "Liabilities": type("LIABILITY"),
  "Equity": type("EQUITY"),
  "Income": type("INCOME"),
  "Expenses": type("EXPENSE"),
  "Stock, quantity": `SELECT COALESCE(SUM("qtyOnHand"), 0)::numeric(20, 3)::text FROM "inventory"`,
  "Stock movements": count("stock_movements"),
  "Invoices": count("sales"),
  "Purchases": count("purchases"),
  "Customers": count("customers"),
  "Suppliers": count("suppliers"),
  "Products": count("products"),
  "Attachments": count("attachments"),
};

export async function keyFigures(db: Pick<ClientBase, "query">): Promise<KeyFigures> {
  const out: KeyFigures = {};
  for (const [name, sql] of Object.entries(FIGURES)) out[name] = String(Object.values((await db.query(sql)).rows[0] as object)[0]);
  return out;
}

/** Every figure of the backup that differs now. A figure that this version no longer knows is a difference too. */
export function differences(saved: KeyFigures, now: KeyFigures): string[] {
  return Object.keys(saved).filter((k) => saved[k] !== now[k]).map((k) => `${k}: ${saved[k]} in the backup, ${now[k] ?? "unknown"} now`);
}
