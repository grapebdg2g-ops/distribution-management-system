/**
 * Phase 5 Step 10c (docs/PHASE5_STEP10_PLAN.md §11): every table of the database is either protected by triggers or named
 * here with the reason why not, so a table added later without protection fails this test. (Direct attacks on every
 * Phase 5 record table run on real documents in tests/e2e/phase5zzzzzz-database-protection.spec.ts.)
 */
import { beforeAll, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ownerDb } from "../owner-db";
import { freshDb } from "../helpers";

/** No record of money, stock, approval or message: master data, configuration, drafts, or technical rows. */
const PLAIN: Record<string, string> = {
  _prisma_migrations: "written by Prisma",
  attachments: "unused until Phase 6 (P5-Q12)", commissions: "unused Phase 1 table; commission_statements replaced it", rep_customer_assignments: "unused Phase 1 table; customer_rep_assignments replaced it",
  brands: "master data", units: "master data", product_categories: "master data", products: "master data", customer_product_prices: "master data", warehouses: "master data", company: "master data",
  users: "master data", permissions: "configuration", role_permissions: "configuration", system_settings: "configuration", document_sequences: "configuration",
  sales_orders: "an order posts nothing", sales_order_items: "an order posts nothing",
  inventory: "derived from stock_movements; compared at commit and by db:verify",
  sessions: "technical", rate_limits: "technical", idempotency_keys: "technical", notifications: "technical",
};
/** Guards against some operations only: rows are edited by the application, and foreign keys refuse removing used ones. */
const PARTIAL: Record<string, string> = { areas: "D", expense_categories: "IU", income_categories: "IU", sales_representatives: "IUD", suppliers: "U" };

beforeAll(freshDb);

it("every table is guarded against UPDATE, DELETE and TRUNCATE, or listed with a reason", async () => {
  const rows = await prisma.$queryRaw<{ t: string; ops: string }[]>`
    SELECT c.relname AS t, CONCAT(
      CASE WHEN bool_or(g.tgtype & 4 > 0) THEN 'I' END, CASE WHEN bool_or(g.tgtype & 16 > 0 AND g.tgtype & 2 > 0) THEN 'U' END,
      CASE WHEN bool_or(g.tgtype & 8 > 0 AND g.tgtype & 2 > 0) THEN 'D' END, CASE WHEN bool_or(g.tgtype & 32 > 0) THEN 'T' END) AS ops
    FROM pg_class c LEFT JOIN pg_trigger g ON g.tgrelid = c.oid AND NOT g.tgisinternal AND g.tgenabled = 'O'
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' GROUP BY 1 ORDER BY 1`;
  const bad = rows.filter(({ t, ops }) => (t in PLAIN ? ops !== "" : t in PARTIAL ? ops !== PARTIAL[t] : !ops.endsWith("UDT"))).map((r) => `${r.t}: ${r.ops || "none"}`);
  expect(bad).toEqual([]);
  expect(rows.length).toBeGreaterThan(80);
  const names = new Set(rows.map((r) => r.t));
  expect([...Object.keys(PLAIN), ...Object.keys(PARTIAL)].filter((t) => !names.has(t))).toEqual([]);
});

it("areas and SR / DSRs cannot be emptied: the tables that refer to them refuse", async () => {
  for (const t of ["areas", "sales_representatives"]) for (const how of ["", " CASCADE"]) {
    await expect(ownerDb.$executeRawUnsafe(`TRUNCATE "${t}"${how}`), t + how).rejects.toThrow(how ? /DMS_IMMUTABLE/ : /foreign key/);
  }
});
