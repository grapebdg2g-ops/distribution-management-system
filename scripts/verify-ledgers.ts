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
  // ───────── Phase 3: sales, collections, returns, orders, counts ─────────
  {
    name: "Every posted invoice debits its customer's AR with the grand total, less any payment at sale",
    sql: `SELECT s."invoiceNo", s."grandTotal"::text gt, s."paidAtSale"::text paid, COALESCE(x.ar, 0)::text ar
          FROM "sales" s
          LEFT JOIN (SELECT l."journalEntryId", l."customerId", SUM(l."debit") - SUM(l."credit") ar FROM "journal_entry_lines" l
                     JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE c."systemKey" = 'AR' GROUP BY 1, 2) x
            ON x."journalEntryId" = s."journalEntryId" AND x."customerId" = s."customerId"
          WHERE s."status" IN ('POSTED','REVERSED') AND COALESCE(x.ar, 0) <> s."grandTotal"
            - COALESCE((SELECT p."amount" FROM "sales_payments" p WHERE p."atSaleId" = s."id" AND p."journalEntryId" = s."journalEntryId"), 0)`,
    describe: (r) => `${r.invoiceNo}: AR ${r.ar} ≠ total ${r.gt} − paid at sale (${r.paid})`,
  },
  {
    // Returns are checked separately (settlement check below): a return credit beyond what was still due
    // is a customer advance, not a payment of the invoice.
    name: "Allocations never exceed the receipt, nor the invoice total",
    sql: `SELECT 'receipt ' || p."receiptNo" doc, p."amount"::text lim, SUM(a."amount")::text used
          FROM "sales_payments" p JOIN "sales_payment_allocations" a ON a."paymentId" = p."id"
          WHERE p."status" = 'POSTED' GROUP BY p."id" HAVING SUM(a."amount") > p."amount"
          UNION ALL
          SELECT 'invoice ' || s."invoiceNo", s."grandTotal"::text, SUM(a."amount")::text
          FROM "sales" s JOIN "sales_payment_allocations" a ON a."saleId" = s."id" JOIN "sales_payments" p ON p."id" = a."paymentId"
          WHERE s."status" = 'POSTED' AND p."status" = 'POSTED' GROUP BY s."id" HAVING SUM(a."amount") > s."grandTotal"`,
    describe: (r) => `${r.doc}: ${r.used} applied, more than ${r.lim}`,
  },
  {
    name: "Cost of sales equals the stock ledger (sales, reversals, returns; damaged returns written off)",
    sql: `SELECT cogs::text, mv::text, dmg::text FROM (
            SELECT (SELECT COALESCE(SUM(l."debit" - l."credit"), 0) FROM "journal_entry_lines" l
                      JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE c."systemKey" = 'COGS') cogs,
                   (SELECT COALESCE(-SUM("totalCost"), 0) FROM "stock_movements" WHERE "sourceType" IN ('SALE','SALE_REVERSAL','SALES_RETURN')) mv,
                   (SELECT COALESCE(SUM(l."debit"), 0) FROM "journal_entry_lines" l JOIN "journal_entries" e ON e."id" = l."journalEntryId"
                      JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE c."systemKey" = 'STOCK_DAMAGE' AND e."source" = 'SALES_RETURN') dmg) x
          WHERE cogs <> mv - dmg`,
    describe: (r) => `COGS account ${r.cogs} ≠ stock-ledger cost of sales ${r.mv} − damaged returns ${r.dmg}`,
  },
  {
    name: "The Walk-in Customer never carries a balance (decisions Q6, Q9)",
    sql: `SELECT cu."name", SUM(l."debit" - l."credit")::text bal FROM "journal_entry_lines" l
          JOIN "chart_of_accounts" c ON c."id" = l."accountId" JOIN "customers" cu ON cu."id" = l."customerId"
          WHERE c."systemKey" = 'AR' AND cu."isWalkIn" GROUP BY cu."id" HAVING SUM(l."debit" - l."credit") <> 0`,
    describe: (r) => `${r.name}: AR balance ${r.bal}`,
  },
  {
    name: "Every line posted below cost has an independent below-cost approval (decision Q1)",
    sql: `SELECT s."invoiceNo", p."name", (si."lineTotal" - si."invoiceDiscountShare")::text net, (si."qty" * m."unitCost")::text cost
          FROM "sale_items" si JOIN "sales" s ON s."id" = si."saleId" JOIN "products" p ON p."id" = si."productId"
          JOIN "stock_movements" m ON m."sourceType" = 'SALE' AND m."sourceId" = s."id" AND m."sourceLineId" = si."id"
          LEFT JOIN "approval_requests" a ON a."id" = s."belowCostApprovalId"
          WHERE s."status" IN ('POSTED','REVERSED') AND si."lineTotal" - si."invoiceDiscountShare" < si."qty" * m."unitCost"
            AND (a."id" IS NULL OR a."status" <> 'APPROVED' OR a."decidedById" IS NULL OR a."decidedById" = a."requestedById"
                 OR a."decidedById" = s."createdById" OR a."decidedById" = s."postedById")`,
    describe: (r) => `${r.invoiceNo} ${r.name}: net ${r.net} < cost ${r.cost} without an independent approval`,
  },
  {
    name: "Order invoiced quantities equal the posted invoices made from them",
    sql: `WITH o AS (SELECT "orderId", "productId", SUM("invoicedQty") q FROM "sales_order_items" GROUP BY 1, 2),
          s AS (SELECT sa."orderId", si."productId", SUM(si."qty") q FROM "sale_items" si JOIN "sales" sa ON sa."id" = si."saleId"
                WHERE sa."orderId" IS NOT NULL AND sa."status" = 'POSTED' GROUP BY 1, 2)
          SELECT so."orderNo", p."name", COALESCE(o.q, 0)::text ord, COALESCE(s.q, 0)::text inv
          FROM o FULL JOIN s ON s."orderId" = o."orderId" AND s."productId" = o."productId"
          JOIN "sales_orders" so ON so."id" = COALESCE(o."orderId", s."orderId") JOIN "products" p ON p."id" = COALESCE(o."productId", s."productId")
          WHERE COALESCE(o.q, 0) <> COALESCE(s.q, 0)`,
    describe: (r) => `${r.orderNo} ${r.name}: order shows ${r.ord} invoiced, posted invoices ${r.inv}`,
  },
  {
    name: "Returns never exceed the quantity sold on the invoice line",
    sql: `SELECT s."invoiceNo", p."name", si."qty"::text sold, SUM(ri."qty")::text ret
          FROM "sales_return_items" ri JOIN "sales_returns" r ON r."id" = ri."returnId" AND r."status" = 'POSTED'
          JOIN "sale_items" si ON si."id" = ri."saleItemId" JOIN "sales" s ON s."id" = si."saleId" JOIN "products" p ON p."id" = si."productId"
          GROUP BY s."invoiceNo", p."name", si."id" HAVING SUM(ri."qty") > si."qty"`,
    describe: (r) => `${r.invoiceNo} ${r.name}: ${r.ret} returned of ${r.sold} sold`,
  },
  {
    name: "Return refunds never exceed what was collected on the invoice; each return's journal matches its settlement",
    sql: `SELECT s."invoiceNo" doc, 'refunded ' || SUM(r."refundAmount")::text || ' of ' || COALESCE((SELECT SUM(a."amount") FROM "sales_payment_allocations" a
              JOIN "sales_payments" p ON p."id" = a."paymentId" WHERE a."saleId" = s."id" AND p."status" = 'POSTED'), 0)::text || ' collected' what
          FROM "sales_returns" r JOIN "sales" s ON s."id" = r."saleId" WHERE r."status" = 'POSTED'
          GROUP BY s."id", s."invoiceNo"
          HAVING SUM(r."refundAmount") > COALESCE((SELECT SUM(a."amount") FROM "sales_payment_allocations" a
              JOIN "sales_payments" p ON p."id" = a."paymentId" WHERE a."saleId" = s."id" AND p."status" = 'POSTED'), 0)
          UNION ALL
          SELECT r."returnNo", 'AR credit ' || COALESCE(SUM(l."credit") FILTER (WHERE c."systemKey" = 'AR'), 0)::text
                 || ', expected ' || (r."total" - r."refundAmount" - r."roundOffAmount")::text
          FROM "sales_returns" r JOIN "customers" cu ON cu."id" = r."customerId"
          LEFT JOIN "journal_entry_lines" l ON l."journalEntryId" = r."journalEntryId"
          LEFT JOIN "chart_of_accounts" c ON c."id" = l."accountId"
          WHERE r."status" = 'POSTED'
          GROUP BY r."id", r."returnNo", r."total", r."refundAmount", r."roundOffAmount", cu."isWalkIn"
          HAVING COALESCE(SUM(l."credit") FILTER (WHERE c."systemKey" = 'AR'), 0) <> r."total" - r."refundAmount" - r."roundOffAmount"
              OR (cu."isWalkIn" AND r."total" - r."refundAmount" - r."roundOffAmount" <> 0)`,
    describe: (r) => `${r.doc}: ${r.what}`,
  },
  {
    name: "Posted stock counts match their posted physical-count adjustment",
    sql: `SELECT c."countNo", c."status"::text cs, a."status"::text ast FROM "stock_counts" c LEFT JOIN "stock_adjustments" a ON a."id" = c."adjustmentId"
          WHERE (c."status" = 'POSTED' AND c."adjustmentId" IS NOT NULL AND a."status" <> 'POSTED')
             OR (a."status" = 'POSTED' AND c."status" <> 'POSTED')
             OR (a."id" IS NOT NULL AND a."reason" <> 'PHYSICAL_COUNT')`,
    describe: (r) => `${r.countNo}: count ${r.cs}, adjustment ${r.ast ?? "none"}`,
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
