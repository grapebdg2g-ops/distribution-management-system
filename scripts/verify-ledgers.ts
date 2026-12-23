/**
 * Ledger integrity check (read-only).  Run: npm run db:verify
 *
 * Re-derives every control figure from the immutable journal lines and stock
 * movements and compares them with the header totals and the inventory table.
 * Exits with code 1 when any check fails, so it can run from cron or CI.
 * Uses DATABASE_URL (or the first CLI argument as a connection string).
 */
import "dotenv/config";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { sha256OfFile } from "../src/server/files/backup-archive";
import { APPEND_ONLY_TABLES, DELETE_TABLES, READ_ONLY_TABLES } from "../prisma/seed/app-role";
import { PARAMETER_LOG_SQL, parameterLoggingWarnings, type ParameterLogValues } from "../src/lib/parameter-logging";

type Check = {
  name: string;
  sql: string;
  describe: (row: Record<string, unknown>) => string;
  /** A part of the check that cannot be done in SQL. */
  also?: (db: Client) => Promise<string[]>;
};

/** The approval limit in force when a row was written: the value before the first later change, else today's. */
const limitAt = (at: string) => `COALESCE((SELECT CASE WHEN (a."before"->'posting.journalApprovalThreshold') #>> '{}' ~ '^\\d+(\\.\\d{1,2})?$'
                                         THEN ((a."before"->'posting.journalApprovalThreshold') #>> '{}')::numeric ELSE 50000 END
                               FROM "audit_logs" a
                              WHERE a."action" = 'UPDATE_SETTINGS' AND a."entity" = 'SystemSetting'
                                AND a."after" ? 'posting.journalApprovalThreshold' AND a."createdAt" > ${at}
                              ORDER BY a."createdAt" LIMIT 1), dms_approval_threshold())`;

/** Values that must never be stored in a message: the passwords and keys of this server's environment, 8 characters or more. */
export function storedSecrets(env: Record<string, string | undefined> = process.env): string[] {
  const passwords = [env.DATABASE_URL, env.DATABASE_OWNER_URL, env.TEST_DATABASE_URL].map((u) => {
    try {
      return u ? decodeURIComponent(new URL(u).password) : undefined;
    } catch {
      return undefined;
    }
  });
  return [env.SMTP_PASSWORD, env.DMS_DB_WRITE_KEY, env.DMS_DB_WRITE_KEY_PREVIOUS, ...passwords].filter((v): v is string => !!v && v.length >= 8);
}

/** Compared here, page by page: the secrets are never sent to the database and never printed. */
async function secretsInMessages(db: Client): Promise<string[]> {
  const secrets = storedSecrets();
  if (!secrets.length) return [];
  const found: string[] = [];
  const holds = (row: Record<string, unknown>) => secrets.some((s) => Object.values(row).some((v) => typeof v === "string" && v.includes(s)));
  for (const t of (await db.query(`SELECT * FROM "message_templates"`)).rows) if (holds(t)) found.push(`template ${t.event} / ${t.channel} holds a configured secret`);
  for (let after = ""; ; ) {
    const { rows } = await db.query(`SELECT "id", "recipient", "subject", "body", "providerRef", "error" FROM "sms_logs" WHERE "id" > $1 ORDER BY "id" LIMIT 5000`, [after]);
    for (const m of rows) if (holds(m)) found.push(`message ${m.id} holds a configured secret`);
    if (rows.length < 5000) return found;
    after = rows[rows.length - 1].id;
  }
}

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
  },  // ───────── Phase 4: accounting documents, approvals, period lock and year-end close (plan §M9) ─────────
  {
    name: "AR control equals the sum of customer balances; AP control equals the sum of supplier balances",
    sql: `SELECT k, gl::text, sub::text FROM (
            SELECT 'AR' k, COALESCE(SUM(l."debit" - l."credit"), 0) gl,
                   COALESCE(SUM(l."debit" - l."credit") FILTER (WHERE cu."id" IS NOT NULL), 0) sub
              FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
              LEFT JOIN "customers" cu ON cu."id" = l."customerId" WHERE c."systemKey" = 'AR'
            UNION ALL
            SELECT 'AP', COALESCE(SUM(l."credit" - l."debit"), 0),
                   COALESCE(SUM(l."credit" - l."debit") FILTER (WHERE su."id" IS NOT NULL), 0)
              FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
              LEFT JOIN "suppliers" su ON su."id" = l."supplierId" WHERE c."systemKey" = 'AP') x
          WHERE gl <> sub`,
    describe: (r) => `${r.k} control account ${r.gl} ≠ Σ ${r.k === "AR" ? "customer" : "supplier"} sub-ledgers ${r.sub}`,
  },
  {
    name: "Inventory control account equals Σ quantity × weighted average cost (within rounding)",
    sql: `SELECT gl::text, v::text FROM (
            SELECT (SELECT COALESCE(SUM(l."debit" - l."credit"), 0) FROM "journal_entry_lines" l
                      JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE c."systemKey" = 'INVENTORY') gl,
                   (SELECT COALESCE(SUM(ROUND("qtyOnHand" * "avgCost", 2)), 0) FROM "inventory") v,
                   (SELECT COUNT(*) FROM "inventory") n) x
          WHERE ABS(gl - v) > GREATEST(0.01 * n, 0.01)`,
    describe: (r) => `Inventory account ${r.gl} vs Σ qty × WAC ${r.v}`,
  },
  {
    name: "Every posted or reversed voucher, expense and income has exactly one matching journal entry",
    sql: `WITH docs AS (
            SELECT 'Voucher' kind, v."id", COALESCE(v."voucherNo", v."id") no, v."status"::text st, v."journalEntryId" je, v."reversalEntryId" re,
                   v."amount" amt, 'VOUCHER' src FROM "transactions" v
            UNION ALL
            SELECT 'Expense', x."id", x."expenseNo", x."status"::text, x."journalEntryId", x."reversalEntryId", x."amount", 'EXPENSE' FROM "expenses" x
            UNION ALL
            SELECT 'Income', i."id", i."incomeNo", i."status"::text, i."journalEntryId", i."reversalEntryId", i."amount", 'INCOME' FROM "incomes" i)
          SELECT d.kind, d.no, d.st, problem FROM docs d
          LEFT JOIN "journal_entries" e ON e."id" = d.je
          LEFT JOIN "journal_entries" r ON r."id" = d.re
          CROSS JOIN LATERAL (SELECT CASE
            WHEN d.st IN ('DRAFT', 'PENDING_APPROVAL') AND d.je IS NOT NULL THEN 'an unposted document has a journal entry'
            WHEN d.st IN ('POSTED', 'REVERSED') AND e."id" IS NULL THEN 'no journal entry'
            WHEN e."source"::text <> d.src OR e."sourceId" IS DISTINCT FROM d."id" THEN 'its journal entry belongs to another document (' || e."entryNo" || ')'
            WHEN e."totalDebit" <> d.amt THEN 'journal ' || e."entryNo" || ' is for ' || e."totalDebit" || ', the document for ' || d.amt
            WHEN d.st = 'POSTED' AND e."status" <> 'POSTED' THEN 'journal ' || e."entryNo" || ' is ' || e."status"
            WHEN d.st = 'REVERSED' AND (e."status" <> 'REVERSED' OR r."id" IS NULL OR r."reversalOfId" IS DISTINCT FROM e."id")
              THEN 'reversed, but journal ' || e."entryNo" || ' has no matching reversal entry'
            WHEN (SELECT COUNT(*) FROM "journal_entries" o WHERE o."source"::text = d.src AND o."sourceId" = d."id") > 1 THEN 'more than one journal entry'
          END problem) p
          WHERE problem IS NOT NULL
          UNION ALL
          SELECT CASE e."source"::text WHEN 'VOUCHER' THEN 'Voucher' WHEN 'EXPENSE' THEN 'Expense' ELSE 'Income' END, e."entryNo", e."status"::text,
                 'journal entry with no ' || lower(e."source"::text) || ' document'
          FROM "journal_entries" e
          WHERE e."source" IN ('VOUCHER', 'EXPENSE', 'INCOME')
            AND NOT EXISTS (SELECT 1 FROM "transactions" v WHERE v."journalEntryId" = e."id")
            AND NOT EXISTS (SELECT 1 FROM "expenses" x WHERE x."journalEntryId" = e."id")
            AND NOT EXISTS (SELECT 1 FROM "incomes" i WHERE i."journalEntryId" = e."id")`,
    describe: (r) => `${r.kind} ${r.no} (${String(r.st).toLowerCase()}): ${r.problem}`,
  },
  {
    name: "Nothing dated on or before a lock date was recorded after that lock was set",
    sql: `SELECT f."name" fy, to_char(f."lockedThrough", 'DD-MM-YYYY') lt, 'journal entry' what, e."entryNo" ref,
                 to_char(e."date", 'DD-MM-YYYY') d, to_char(e."createdAt", 'DD-MM-YYYY HH24:MI:SS') at
            FROM "financial_years" f JOIN "journal_entries" e ON e."financialYearId" = f."id"
           WHERE f."lockedThrough" IS NOT NULL AND e."date" <= f."lockedThrough" AND e."createdAt" > f."lockedAt"
             AND e."source"::text <> 'YEAR_END_CLOSE'
          UNION ALL
          SELECT f."name", to_char(f."lockedThrough", 'DD-MM-YYYY'), 'stock movement', m."sourceType" || ' ' || m."sourceId",
                 to_char(m."movementDate", 'DD-MM-YYYY'), to_char(m."createdAt", 'DD-MM-YYYY HH24:MI:SS')
            FROM "financial_years" f JOIN "stock_movements" m ON m."movementDate" BETWEEN f."startDate" AND f."lockedThrough"
           WHERE f."lockedThrough" IS NOT NULL AND m."createdAt" > f."lockedAt"`,
    describe: (r) => `${r.fy} is locked through ${r.lt}, but ${r.what} ${r.ref} dated ${r.d} was recorded at ${r.at}, after the lock`,
  },
  {
    name: "Closed financial years: income and expense accounts net to zero, Drawings is cleared, the close was approved",
    sql: `SELECT f."name" fy, c."code" || ' ' || c."name" what, SUM(l."debit" - l."credit")::text amt
            FROM "financial_years" f
            JOIN "journal_entry_lines" l ON l."date" BETWEEN f."startDate" AND f."endDate"
            JOIN "chart_of_accounts" c ON c."id" = l."accountId"
           WHERE f."isClosed" AND c."type" IN ('INCOME', 'EXPENSE')
           GROUP BY f."id", f."name", c."id", c."code", c."name" HAVING SUM(l."debit" - l."credit") <> 0
          UNION ALL
          SELECT f."name", c."code" || ' ' || c."name", SUM(l."debit" - l."credit")::text
            FROM "financial_years" f
            JOIN "journal_entry_lines" l ON l."date" <= f."endDate"
            JOIN "chart_of_accounts" c ON c."id" = l."accountId"
           WHERE f."isClosed" AND c."systemKey" = 'DRAWINGS'
           GROUP BY f."id", f."name", c."code", c."name" HAVING SUM(l."debit" - l."credit") <> 0
          UNION ALL
          SELECT f."name", 'year-end close', CASE
              WHEN f."lockedThrough" IS DISTINCT FROM f."endDate" THEN 'not locked through the year end'
              WHEN NOT dms_approval_ok(f."closeApprovalId", 'YEAR_END_CLOSE', ARRAY[f."id"], true) THEN 'no close approved by two different Admins'
              ELSE (SELECT COUNT(*) FROM "journal_entries" e WHERE e."financialYearId" = f."id" AND e."source"::text = 'YEAR_END_CLOSE'
                      AND e."approvalRequestId" = f."closeApprovalId")::text || ' approved closing entries (expected 1)' END
            FROM "financial_years" f
           WHERE f."isClosed" AND (f."lockedThrough" IS DISTINCT FROM f."endDate"
              OR NOT dms_approval_ok(f."closeApprovalId", 'YEAR_END_CLOSE', ARRAY[f."id"], true)
              OR (SELECT COUNT(*) FROM "journal_entries" e WHERE e."financialYearId" = f."id" AND e."source"::text = 'YEAR_END_CLOSE') <> 1
              OR NOT EXISTS (SELECT 1 FROM "journal_entries" e WHERE e."financialYearId" = f."id" AND e."source"::text = 'YEAR_END_CLOSE'
                               AND e."approvalRequestId" = f."closeApprovalId"))
          UNION ALL
          SELECT f."name", 'closing entry ' || e."entryNo", 'posted in a year that is not closed'
            FROM "journal_entries" e JOIN "financial_years" f ON f."id" = e."financialYearId"
           WHERE e."source"::text = 'YEAR_END_CLOSE' AND NOT f."isClosed"`,
    describe: (r) => `${r.fy}: ${r.what} — ${/^-?\d/.test(String(r.amt)) ? `balance ${r.amt}, expected 0` : r.amt}`,
  },
  {
    name: "Every applied period unlock was approved by two different Admins, once",
    sql: `SELECT f."name" fy, u."approvalId" ref FROM "financial_year_unlocks" u JOIN "financial_years" f ON f."id" = u."financialYearId"
           WHERE NOT dms_approval_ok(u."approvalId", 'PERIOD_UNLOCK', ARRAY[u."financialYearId"], true)
          UNION ALL
          SELECT f."name", f."lastUnlockApprovalId" FROM "financial_years" f
           WHERE f."lastUnlockApprovalId" IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM "financial_year_unlocks" u WHERE u."approvalId" = f."lastUnlockApprovalId")`,
    describe: (r) => `${r.fy}: unlock ${r.ref} has no valid two-Admin approval record`,
  },
  {
    name: "Receivables and payables are moved only by journal vouchers, never by receipt, payment or contra vouchers",
    sql: `SELECT v."voucherNo", v."type"::text t, c."systemKey" k FROM "journal_entry_lines" l
            JOIN "journal_entries" e ON e."id" = l."journalEntryId"
            JOIN "chart_of_accounts" c ON c."id" = l."accountId"
            JOIN "transactions" v ON v."id" = e."sourceId"
           WHERE e."source" = 'VOUCHER' AND c."systemKey" IN ('AR', 'AP') AND v."type" <> 'JOURNAL'`,
    describe: (r) => `${r.voucherNo} (${String(r.t).toLowerCase()} voucher) posts to ${r.k}`,
  },
  {
    name: "Vouchers, expenses and income never post to SR Receivable, Commission Payable or Inventory",
    sql: `SELECT e."entryNo", e."source"::text src, c."code" || ' ' || c."name" acc FROM "journal_entry_lines" l
            JOIN "journal_entries" e ON e."id" = l."journalEntryId"
            JOIN "chart_of_accounts" c ON c."id" = l."accountId"
           WHERE e."source" IN ('VOUCHER', 'EXPENSE', 'INCOME') AND c."systemKey" IN ('SR_RECEIVABLE', 'COMMISSION_PAYABLE', 'INVENTORY')`,
    describe: (r) => `${r.entryNo} (${String(r.src).toLowerCase()}) posts to ${r.acc}`,
  },
  {
    // The limit in force when the voucher was posted: the value an audited settings change replaced
    // after that time, or the current setting when it has not changed since (default 50,000).
    name: "Every journal voucher above the approval limit, or using Opening Balance Equity (3900), has an approved request",
    sql: `WITH jv AS (
            SELECT v."id", v."voucherNo", v."amount", v."approvalRequestId", e."approvalRequestId" je_appr, e."createdAt",
                   EXISTS (SELECT 1 FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
                            WHERE l."journalEntryId" = e."id" AND c."systemKey" = 'OPENING_EQUITY') obe,
                   COALESCE((SELECT CASE WHEN (a."before"->'posting.journalApprovalThreshold') #>> '{}' ~ '^\\d+(\\.\\d{1,2})?$'
                                         THEN ((a."before"->'posting.journalApprovalThreshold') #>> '{}')::numeric ELSE 50000 END
                               FROM "audit_logs" a
                              WHERE a."action" = 'UPDATE_SETTINGS' AND a."entity" = 'SystemSetting'
                                AND a."after" ? 'posting.journalApprovalThreshold' AND a."createdAt" > e."createdAt"
                              ORDER BY a."createdAt" LIMIT 1), dms_approval_threshold()) lim
              FROM "transactions" v JOIN "journal_entries" e ON e."id" = v."journalEntryId"
             WHERE v."type" = 'JOURNAL' AND v."status" IN ('POSTED', 'REVERSED'))
          SELECT "voucherNo", "amount"::text amt, lim::text, obe,
                 CASE WHEN "approvalRequestId" IS NULL THEN 'no approval request'
                      WHEN "approvalRequestId" IS DISTINCT FROM je_appr THEN 'the journal entry names another approval'
                      ELSE 'its approval is not an approved JOURNAL_VOUCHER request decided by a second person' END problem
            FROM jv
           WHERE (obe OR "amount" > lim)
             AND ("approvalRequestId" IS NULL OR "approvalRequestId" IS DISTINCT FROM je_appr
                  OR NOT dms_approval_ok("approvalRequestId", 'JOURNAL_VOUCHER', ARRAY["id"], false))`,
    describe: (r) => `${r.voucherNo} for ${r.amt}${r.obe ? " uses 3900" : ` is above the limit ${r.lim}`}: ${r.problem}`,
  },
  {
    name: "Customer and supplier opening-balance figures equal their opening-balance ledger lines",
    sql: `WITH ob AS (
            SELECT l."customerId", l."supplierId", SUM(l."debit" - l."credit") dr_cr, MIN(e."date") d
              FROM "journal_entry_lines" l JOIN "journal_entries" e ON e."id" = l."journalEntryId"
             WHERE e."source" = 'OPENING_BALANCE' AND e."status" = 'POSTED' AND e."reversalOfId" IS NULL
               AND (l."customerId" IS NOT NULL OR l."supplierId" IS NOT NULL)
             GROUP BY l."customerId", l."supplierId")
          SELECT 'customer' kind, cu."code", cu."openingBalance"::text shown, COALESCE(ob.dr_cr, 0)::text ledger
            FROM "customers" cu LEFT JOIN ob ON ob."customerId" = cu."id" AND ob."supplierId" IS NULL
           WHERE cu."openingBalance" <> COALESCE(ob.dr_cr, 0) OR cu."openingBalanceDate" IS DISTINCT FROM ob.d
          UNION ALL
          SELECT 'supplier', su."code", su."openingBalance"::text, COALESCE(-ob.dr_cr, 0)::text
            FROM "suppliers" su LEFT JOIN ob ON ob."supplierId" = su."id" AND ob."customerId" IS NULL
           WHERE su."openingBalance" <> COALESCE(-ob.dr_cr, 0) OR su."openingBalanceDate" IS DISTINCT FROM ob.d`,
    describe: (r) => `${r.kind} ${r.code}: opening balance shown ${r.shown}, opening-balance ledger ${r.ledger} (dates must match too)`,
  },
  // ---- Phase 5 R1: reversals of posted shortage write-offs and commission offsets (docs/PHASE5_PLAN.md §18) ----
  {
    name: "Every write-off / commission offset reversal is the mirror reversal of its own posted document's entry",
    sql: `WITH o AS (
            SELECT w."id", w."writeOffNo" no, w."status"::text st, w."repId", w."amount", w."journalEntryId" je, 'writeOffId' k FROM "sr_write_offs" w
            UNION ALL
            SELECT c."id", c."offsetNo", c."status"::text, c."repId", c."amount", c."journalEntryId", 'offsetId' FROM "commission_offsets" c)
          SELECT r."reversalNo", o.no,
                 CASE WHEN o.st <> 'POSTED' THEN 'the original is not posted'
                      WHEN r."repId" <> o."repId" OR r."amount" <> o."amount" THEN 'rep or amount differs from the original'
                      WHEN e."id" IS NULL OR e."source" <> 'REVERSAL' OR e."reversalOfId" IS DISTINCT FROM o.je THEN 'its entry is not the reversal of the original entry'
                      ELSE 'the reversal entry total ' || e."totalDebit"::text || ' differs from ' || r."amount"::text END problem
            FROM "sr_adjustment_reversals" r
            JOIN o ON o."id" = COALESCE(r."writeOffId", r."offsetId")
            LEFT JOIN "journal_entries" e ON e."id" = r."reversalEntryId"
           WHERE o.st <> 'POSTED' OR r."repId" <> o."repId" OR r."amount" <> o."amount"
              OR e."id" IS NULL OR e."source" <> 'REVERSAL' OR e."reversalOfId" IS DISTINCT FROM o.je OR e."totalDebit" <> r."amount"`,
    describe: (r) => `${r.reversalNo} (of ${r.no}): ${r.problem}`,
  },
  {
    name: "A posted write-off / commission offset entry is REVERSED exactly when it has one reversal document",
    sql: `WITH o AS (
            SELECT w."writeOffNo" no, w."journalEntryId" je, EXISTS (SELECT 1 FROM "sr_adjustment_reversals" r WHERE r."writeOffId" = w."id") has_rev
              FROM "sr_write_offs" w WHERE w."status" = 'POSTED'
            UNION ALL
            SELECT c."offsetNo", c."journalEntryId", EXISTS (SELECT 1 FROM "sr_adjustment_reversals" r WHERE r."offsetId" = c."id")
              FROM "commission_offsets" c WHERE c."status" = 'POSTED')
          SELECT o.no, e."status"::text st, o.has_rev
            FROM o JOIN "journal_entries" e ON e."id" = o.je
           WHERE (e."status" = 'REVERSED') <> o.has_rev`,
    describe: (r) => `${r.no}: journal entry ${r.st}, ${r.has_rev ? "has" : "has no"} reversal document`,
  },
  {
    // The limit in force when the reversal was made (as for journal vouchers above). A direct reversal is never by
    // the original poster (the approver whose decision posted the document); a reversal above the limit carries an
    // approved request of the matching type for that document, decided by someone other than the requester (O1).
    name: "Write-off / offset reversals above the approval limit were approved by a second person; direct ones were not made by the poster",
    sql: `WITH r AS (
            SELECT r."reversalNo", r."amount", r."approvalId", r."reversedById", COALESCE(r."writeOffId", r."offsetId") oid,
                   CASE WHEN r."writeOffId" IS NOT NULL THEN 'SR_WRITE_OFF_REVERSAL' ELSE 'COMMISSION_OFFSET_REVERSAL' END t,
                   COALESCE(w."decidedById", c."decidedById") poster, e."approvalRequestId" je_appr,
                   COALESCE((SELECT CASE WHEN (a."before"->'posting.journalApprovalThreshold') #>> '{}' ~ '^\\d+(\\.\\d{1,2})?$'
                                         THEN ((a."before"->'posting.journalApprovalThreshold') #>> '{}')::numeric ELSE 50000 END
                               FROM "audit_logs" a
                              WHERE a."action" = 'UPDATE_SETTINGS' AND a."entity" = 'SystemSetting'
                                AND a."after" ? 'posting.journalApprovalThreshold' AND a."createdAt" > r."createdAt"
                              ORDER BY a."createdAt" LIMIT 1), dms_approval_threshold()) lim
              FROM "sr_adjustment_reversals" r
              LEFT JOIN "sr_write_offs" w ON w."id" = r."writeOffId"
              LEFT JOIN "commission_offsets" c ON c."id" = r."offsetId"
              JOIN "journal_entries" e ON e."id" = r."reversalEntryId")
          SELECT "reversalNo", "amount"::text amt, lim::text,
                 CASE WHEN "approvalId" IS NULL AND "amount" > lim THEN 'above the limit without an approval request'
                      WHEN "approvalId" IS NULL THEN 'reversed directly by the user who posted the original'
                      WHEN "approvalId" IS DISTINCT FROM je_appr THEN 'the journal entry names another approval'
                      ELSE 'its approval is not an approved ' || t || ' request for this document decided by a second person' END problem
            FROM r
           WHERE ("approvalId" IS NULL AND ("amount" > lim OR "reversedById" = poster))
              OR ("approvalId" IS NOT NULL AND ("approvalId" IS DISTINCT FROM je_appr OR NOT dms_approval_ok("approvalId", t, ARRAY[oid], false)))`,
    describe: (r) => `${r.reversalNo} for ${r.amt} (limit ${r.lim}): ${r.problem}`,
  },
  // ---- Phase 5 Step 4: commission (docs/PHASE5_PLAN.md M3, §19 G1–G9) ----
  {
    name: "Commission statements equal the sum of their lines; each line uses its rule's rate for a date the rule covers, rounded half up",
    sql: `WITH t AS (SELECT "statementId", SUM("base") b, SUM("amount") a FROM "commission_statement_lines" GROUP BY 1)
          SELECT s."statementNo" no, 'base / amount ' || s."base" || ' / ' || s."amount" || ' differ from its lines ' || COALESCE(t.b, 0) || ' / ' || COALESCE(t.a, 0) problem
            FROM "commission_statements" s LEFT JOIN t ON t."statementId" = s."id"
           WHERE s."status" <> 'DRAFT' AND (s."base" <> COALESCE(t.b, 0) OR s."amount" <> COALESCE(t.a, 0))
          UNION ALL
          SELECT s."statementNo", 'line ' || sa."invoiceNo" || ' ' || l."date" || ': ' ||
                 CASE WHEN sa."salesRepId" IS DISTINCT FROM s."repId" THEN 'the invoice belongs to another SR / DSR'
                      WHEN l."date" > s."periodEnd" OR l."priorPeriod" <> (l."date" < s."month") THEN 'dated outside the statement or wrongly marked prior-period'
                      WHEN r."id" IS NULL OR (r."repId" IS NOT NULL AND r."repId" <> s."repId") THEN 'its rule is not for this SR / DSR'
                      WHEN l."date" < r."effectiveFrom" OR l."date" > COALESCE(r."effectiveTo", l."date") THEN 'its rule does not cover the date'
                      WHEN l."rate" <> r."rate" THEN 'rate ' || l."rate" || ' differs from the rule''s ' || r."rate"
                      ELSE 'amount ' || l."amount" || ' is not base × rate ÷ 100 rounded (' || round(l."base" * l."rate" / 100, 2) || ')' END
            FROM "commission_statement_lines" l
            JOIN "commission_statements" s ON s."id" = l."statementId"
            JOIN "sales" sa ON sa."id" = l."saleId"
            LEFT JOIN "commission_rules" r ON r."id" = l."ruleId"
           WHERE s."status" <> 'DRAFT'
             AND (sa."salesRepId" IS DISTINCT FROM s."repId" OR l."date" > s."periodEnd" OR l."priorPeriod" <> (l."date" < s."month")
                  OR r."id" IS NULL OR (r."repId" IS NOT NULL AND r."repId" <> s."repId")
                  OR l."date" < r."effectiveFrom" OR l."date" > COALESCE(r."effectiveTo", l."date")
                  OR l."rate" <> r."rate" OR l."amount" <> round(l."base" * l."rate" / 100, 2))`,
    describe: (r) => `${r.no}: ${r.problem}`,
  },
  {
    // G1 / G2: per invoice, the commissionable collected value on a date is max(0, min(A − F, N − C)) — F = cash refunded
    // by the counted returns (their posted `refundAmount`) — from the events the posted statements counted; posted lines
    // for each invoice and date add up to its change on that date.
    name: "Posted commission statements recompute exactly from the collections, reversals and returns they counted",
    sql: `WITH ev AS (
            SELECT e."saleId", e."date",
                   SUM(CASE WHEN e."kind" = 'RETURN' THEN 0 ELSE e."amount" END) da, SUM(CASE WHEN e."kind" = 'RETURN' THEN e."amount" ELSE 0 END) dc,
                   SUM(CASE WHEN e."kind" = 'RETURN' THEN COALESCE(rt."refundAmount", 0) ELSE 0 END) df
              FROM "commission_statement_events" e JOIN "commission_statements" s ON s."id" = e."statementId"
              LEFT JOIN "sales_returns" rt ON rt."id" = e."returnId"
             WHERE s."status" = 'POSTED' GROUP BY 1, 2),
          cum AS (SELECT "saleId", "date", SUM(da) OVER w a, SUM(dc) OVER w c, SUM(df) OVER w f FROM ev WINDOW w AS (PARTITION BY "saleId" ORDER BY "date")),
          val AS (SELECT cum."saleId", cum."date", GREATEST(LEAST(cum.a - cum.f, sa."subtotal" - sa."invoiceDiscount" - cum.c), 0) v
                    FROM cum JOIN "sales" sa ON sa."id" = cum."saleId"),
          dv AS (SELECT "saleId", "date", v - COALESCE(LAG(v) OVER (PARTITION BY "saleId" ORDER BY "date"), 0) d FROM val),
          ln AS (SELECT l."saleId", l."date", SUM(l."base") b
                   FROM "commission_statement_lines" l JOIN "commission_statements" s ON s."id" = l."statementId"
                  WHERE s."status" = 'POSTED' GROUP BY 1, 2)
          SELECT sa."invoiceNo", COALESCE(dv."date", ln."date")::text d, COALESCE(dv.d, 0)::text expected, COALESCE(ln.b, 0)::text counted
            FROM dv FULL JOIN ln ON ln."saleId" = dv."saleId" AND ln."date" = dv."date"
            JOIN "sales" sa ON sa."id" = COALESCE(dv."saleId", ln."saleId")
           WHERE COALESCE(dv.d, 0) <> COALESCE(ln.b, 0)`,
    describe: (r) => `${r.invoiceNo} on ${r.d}: posted statements count ${r.counted}, the recorded events give ${r.expected}`,
  },
  {
    name: "Every event a posted commission statement counted matches its collection allocation, reversal or posted return",
    sql: `SELECT s."statementNo", e."eventKey", e."kind", e."amount"::text amt, e."date"::text d
            FROM "commission_statement_events" e
            JOIN "commission_statements" s ON s."id" = e."statementId"
            JOIN "sales" sa ON sa."id" = e."saleId"
            LEFT JOIN "sales_payments" p ON p."id" = e."paymentId"
            LEFT JOIN "sales_payment_allocations" al ON al."paymentId" = e."paymentId" AND al."saleId" = e."saleId"
            LEFT JOIN "journal_entries" rv ON rv."reversalOfId" = p."journalEntryId" AND p."journalEntryId" IS NOT NULL
            LEFT JOIN "sales_returns" rt ON rt."id" = e."returnId"
           WHERE s."status" = 'POSTED'
             AND (sa."salesRepId" IS DISTINCT FROM s."repId" OR sa."journalEntryId" IS NULL OR e."date" > s."periodEnd"
                  OR NOT CASE e."kind"
                    WHEN 'ALLOCATION' THEN al."amount" = e."amount" AND COALESCE(al."allocatedOn", p."date") = e."date"
                                          AND e."eventKey" = 'A:' || e."paymentId" || ':' || e."saleId"
                    WHEN 'ALLOCATION_REVERSAL' THEN p."status" = 'REVERSED' AND rv."date" = e."date" AND al."amount" = -e."amount"
                                          AND e."eventKey" = 'X:' || e."paymentId" || ':' || e."saleId"
                    WHEN 'RETURN' THEN rt."status" = 'POSTED' AND rt."saleId" = e."saleId" AND rt."total" = e."amount" AND rt."date" = e."date"
                                          AND e."eventKey" = 'R:' || e."returnId"
                    ELSE false END IS TRUE)`,
    describe: (r) => `${r.statementNo}: event ${r.eventKey} (${r.kind} ${r.amt} on ${r.d}) does not match its source document`,
  },
  {
    name: "Every posted commission statement was approved by a second person holding sr:APPROVE and accounting:APPROVE, and its journal names that approval",
    sql: `SELECT s."statementNo",
                 CASE WHEN NOT dms_approval_ok(s."approvalId", 'COMMISSION_STATEMENT', ARRAY[s."id"], false) THEN 'no approved request decided by a second person'
                      WHEN s."decidedById" IS DISTINCT FROM (SELECT a."decidedById" FROM "approval_requests" a WHERE a."id" = s."approvalId") THEN 'the recorded approver differs from the request''s'
                      WHEN s."decidedById" = s."submittedById" THEN 'approved by its submitter'
                      WHEN (s."amount" <> 0) <> (s."journalEntryId" IS NOT NULL) THEN 'its journal entry is missing or unexpected'
                      ELSE 'its journal entry names another approval or is not posted' END problem
            FROM "commission_statements" s
            LEFT JOIN "journal_entries" e ON e."id" = s."journalEntryId"
           WHERE s."status" = 'POSTED'
             AND (s."approvalId" IS NULL OR NOT dms_approval_ok(s."approvalId", 'COMMISSION_STATEMENT', ARRAY[s."id"], false)
                  OR s."decidedById" IS DISTINCT FROM (SELECT a."decidedById" FROM "approval_requests" a WHERE a."id" = s."approvalId")
                  OR s."decidedById" = s."submittedById"
                  OR (s."amount" <> 0) <> (s."journalEntryId" IS NOT NULL)
                  OR (e."id" IS NOT NULL AND (e."approvalRequestId" IS DISTINCT FROM s."approvalId" OR e."status" <> 'POSTED')))`,
    describe: (r) => `${r.statementNo}: ${r.problem}`,
  },
  {
    // Step 10a: the entry is REVERSED exactly when the payment has its reversal document.
    name: "Every commission payment has one matching journal: Dr Commission Payable (rep) / Cr its money account, same date and amount",
    sql: `SELECT p."paymentNo"
            FROM "commission_payments" p
            JOIN "accounts" m ON m."id" = p."moneyAccountId"
            LEFT JOIN "journal_entries" e ON e."id" = p."journalEntryId"
           WHERE e."id" IS NULL OR e."source" <> 'COMMISSION_PAYMENT' OR e."sourceId" IS DISTINCT FROM p."id" OR e."date" <> p."date"
              OR e."totalDebit" <> p."amount"
              OR (e."status" = 'REVERSED') <> EXISTS (SELECT 1 FROM "commission_payment_reversals" r WHERE r."paymentId" = p."id")
              OR (SELECT COUNT(*) FROM "journal_entry_lines" l WHERE l."journalEntryId" = e."id") <> 2
              OR NOT EXISTS (SELECT 1 FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
                              WHERE l."journalEntryId" = e."id" AND c."systemKey" = 'COMMISSION_PAYABLE' AND l."salesRepId" = p."repId" AND l."debit" = p."amount")
              OR NOT EXISTS (SELECT 1 FROM "journal_entry_lines" l
                              WHERE l."journalEntryId" = e."id" AND l."accountId" = m."coaId" AND l."credit" = p."amount")`,
    describe: (r) => `${r.paymentNo}: its journal entry does not match the payment`,
  },
  {
    // D10 / R1 / OD-36: Commission Payable moves only by posted statements, payments, posted offsets and their reversals.
    name: "Commission Payable (2300) per SR / DSR equals posted statements − payments + payment reversals − posted offsets + offset reversals",
    sql: `WITH docs AS (
            SELECT "journalEntryId" je FROM "commission_statements" WHERE "status" = 'POSTED' AND "journalEntryId" IS NOT NULL
            UNION ALL SELECT "journalEntryId" FROM "commission_payments"
            UNION ALL SELECT "journalEntryId" FROM "commission_payment_reversals"
            UNION ALL SELECT "journalEntryId" FROM "commission_offsets" WHERE "status" = 'POSTED'
            UNION ALL SELECT "reversalEntryId" FROM "sr_adjustment_reversals" WHERE "offsetId" IS NOT NULL),
          stray AS (
            SELECT e."entryNo", l."salesRepId" FROM "journal_entry_lines" l
              JOIN "chart_of_accounts" c ON c."id" = l."accountId" JOIN "journal_entries" e ON e."id" = l."journalEntryId"
             WHERE c."systemKey" = 'COMMISSION_PAYABLE' AND l."journalEntryId" NOT IN (SELECT je FROM docs WHERE je IS NOT NULL)),
          ledger AS (
            SELECT l."salesRepId" rep, SUM(l."credit" - l."debit") bal FROM "journal_entry_lines" l
              JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE c."systemKey" = 'COMMISSION_PAYABLE' GROUP BY 1),
          expected AS (
            SELECT rep, SUM(v) bal FROM (
              SELECT "repId" rep, "amount" v FROM "commission_statements" WHERE "status" = 'POSTED'
              UNION ALL SELECT "repId", -"amount" FROM "commission_payments"
              UNION ALL SELECT p."repId", p."amount" FROM "commission_payment_reversals" r JOIN "commission_payments" p ON p."id" = r."paymentId"
              UNION ALL SELECT "repId", -"amount" FROM "commission_offsets" WHERE "status" = 'POSTED'
              UNION ALL SELECT "repId", "amount" FROM "sr_adjustment_reversals" WHERE "offsetId" IS NOT NULL) x GROUP BY 1)
          SELECT r."code", 'journal ' || st."entryNo" || ' moves Commission Payable without a commission document' problem
            FROM stray st LEFT JOIN "sales_representatives" r ON r."id" = st."salesRepId"
          UNION ALL
          SELECT r."code", 'ledger ' || COALESCE(l.bal, 0) || ', documents ' || COALESCE(x.bal, 0)
            FROM ledger l FULL JOIN expected x ON x.rep = l.rep
            LEFT JOIN "sales_representatives" r ON r."id" = COALESCE(l.rep, x.rep)
           WHERE COALESCE(l.bal, 0) <> COALESCE(x.bal, 0)`,
    describe: (r) => `${r.code ?? "(no rep)"}: ${r.problem}`,
  },
  {
    // Phase 5 Step 10a (OD-36, OD-38). The limit in force when the reversal was made, as for the reversals above.
    name: "Commission payment reversals: mirror journal, never by the payment's recorder, above the approval limit approved by a second person; guards in place",
    sql: `WITH r AS (
            SELECT r.*, p."amount", p."repId", p."createdById" recorder, p."journalEntryId" pje, m."coaId",
                   COALESCE((SELECT CASE WHEN (a."before"->'posting.journalApprovalThreshold') #>> '{}' ~ '^\\d+(\\.\\d{1,2})?$'
                                         THEN ((a."before"->'posting.journalApprovalThreshold') #>> '{}')::numeric ELSE 50000 END
                               FROM "audit_logs" a
                              WHERE a."action" = 'UPDATE_SETTINGS' AND a."entity" = 'SystemSetting'
                                AND a."after" ? 'posting.journalApprovalThreshold' AND a."createdAt" > r."createdAt"
                              ORDER BY a."createdAt" LIMIT 1), dms_approval_threshold()) lim
              FROM "commission_payment_reversals" r
              JOIN "commission_payments" p ON p."id" = r."paymentId" JOIN "accounts" m ON m."id" = p."moneyAccountId"),
          x AS (
            SELECT r."reversalNo" no, CASE
                WHEN e."id" IS NULL OR e."source" <> 'REVERSAL' OR e."reversalOfId" IS DISTINCT FROM r.pje OR e."date" <> r."date" OR e."totalDebit" <> r."amount"
                  OR (SELECT COUNT(*) FROM "journal_entry_lines" l WHERE l."journalEntryId" = e."id") <> 2
                  OR NOT EXISTS (SELECT 1 FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
                                  WHERE l."journalEntryId" = e."id" AND c."systemKey" = 'COMMISSION_PAYABLE' AND l."salesRepId" = r."repId" AND l."credit" = r."amount")
                  OR NOT EXISTS (SELECT 1 FROM "journal_entry_lines" l WHERE l."journalEntryId" = e."id" AND l."accountId" = r."coaId" AND l."debit" = r."amount")
                  THEN 'its journal is not the reversal of the payment''s journal'
                WHEN r."createdById" = r.recorder THEN 'reversed by the user who recorded the payment'
                WHEN r."approvalId" IS NULL AND r."amount" > r.lim THEN 'above the limit without an approval request'
                WHEN r."approvalId" IS DISTINCT FROM e."approvalRequestId" THEN 'the journal entry names another approval'
                WHEN r."approvalId" IS NOT NULL AND (NOT dms_approval_ok(r."approvalId", 'COMMISSION_PAYMENT_REVERSAL', ARRAY[r."paymentId"], false)
                  OR EXISTS (SELECT 1 FROM "approval_requests" a WHERE a."id" = r."approvalId" AND a."decidedById" = r.recorder))
                  THEN 'its approval is not an approved request for this payment decided by a second person who did not record it' END problem
              FROM r LEFT JOIN "journal_entries" e ON e."id" = r."journalEntryId"),
          need(tbl, name) AS (VALUES
              ('commission_payments', 'commission_payments_guard'), ('commission_payments', 'commission_payments_journal'), ('commission_payments', 'dms_no_truncate'),
              ('commission_payment_reversals', 'commission_payment_reversals_guard'), ('commission_payment_reversals', 'commission_payment_reversals_journal'),
              ('commission_payment_reversals', 'dms_no_truncate'), ('journal_entries', 'jes_commission_not_reversed'))
          SELECT no || ': ' || problem AS problem FROM x WHERE problem IS NOT NULL
          UNION ALL
          SELECT 'trigger ' || n.name || ' on ' || n.tbl || ' is missing or disabled' FROM need n
           WHERE NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = to_regclass('"' || n.tbl || '"') AND g.tgname = n.name AND g.tgenabled <> 'D')`,
    describe: (r) => String(r.problem),
  },
  {
    // Phase 5 Step 5 (M4, T1–T15): one target per SR/DSR and whole calendar month, amounts never negative.
    name: "Targets cover whole calendar months of an existing SR / DSR, with sales and collection targets of zero or more",
    sql: `SELECT COALESCE(r."code", t."repId") rep, to_char(t."periodStart", 'YYYY-MM') mon,
                 CASE WHEN r."id" IS NULL THEN 'unknown SR / DSR'
                      WHEN t."periodStart" <> date_trunc('month', t."periodStart")::date
                        OR t."periodEnd" <> (date_trunc('month', t."periodStart") + interval '1 month - 1 day')::date THEN 'not a whole calendar month'
                      ELSE 'negative target' END problem
            FROM "sales_targets" t LEFT JOIN "sales_representatives" r ON r."id" = t."repId"
           WHERE r."id" IS NULL OR t."salesTarget" < 0 OR t."collectionTarget" < 0
              OR t."periodStart" <> date_trunc('month', t."periodStart")::date
              OR t."periodEnd" <> (date_trunc('month', t."periodStart") + interval '1 month - 1 day')::date`,
    describe: (r) => `${r.rep} ${r.mon}: ${r.problem}`,
  },
  {
    // T4, T5: the freeze after a posted commission statement, and never deleting or truncating targets, are database rules.
    name: "Targets are protected by the database: freeze, no delete or truncate, month and amount checks are in place",
    sql: `WITH need(kind, name) AS (VALUES ('trigger', 'sales_targets_guard'), ('trigger', 'sales_targets_freeze_at_commit'), ('trigger', 'dms_no_truncate'),
                                     ('constraint', 'sales_targets_month_start'), ('constraint', 'sales_targets_month_end'), ('constraint', 'sales_targets_amounts'))
          SELECT n.kind, n.name FROM need n
           WHERE (n.kind = 'trigger' AND NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = '"sales_targets"'::regclass AND g.tgname = n.name AND g.tgenabled <> 'D'))
              OR (n.kind = 'constraint' AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = '"sales_targets"'::regclass AND c.conname = n.name AND c.convalidated))`,
    describe: (r) => `${r.kind} ${r.name} is missing or disabled on sales_targets`,
  },
  // ---- Phase 5 Step 6: staff and salary (docs/PHASE5_STEP6_PLAN.md §12). Problems name documents and employee
  // codes only: never a salary amount, and never a legacy NID / salary value (S11, S13, C6). ----
  {
    name: "Salary journal lines and every Salaries Payable (Payroll, 2410) line name the employee; 2410 is posted only by salary documents",
    sql: `SELECT e."entryNo", c."code",
                 CASE WHEN l."employeeId" IS NULL THEN 'a line without its employee' ELSE '2410 posted by a non-salary entry' END problem
            FROM "journal_entry_lines" l JOIN "journal_entries" e ON e."id" = l."journalEntryId" JOIN "chart_of_accounts" c ON c."id" = l."accountId"
           WHERE (dms_is_salary_entry(e."id") AND l."employeeId" IS NULL)
              OR (c."systemKey" = 'PAYROLL_PAYABLE' AND (l."employeeId" IS NULL OR NOT dms_is_salary_entry(e."id")))`,
    describe: (r) => `${r.entryNo} (account ${r.code}): ${r.problem}`,
  },
  {
    name: "Salaries Payable (Payroll) per employee equals posted salary − payments + payment reversals, and is never negative",
    sql: `WITH exp AS (
            SELECT l."employeeId" emp, SUM(l."net") amt FROM "salary_sheet_lines" l JOIN "salary_sheets" s ON s."id" = l."sheetId"
             WHERE s."status" = 'POSTED' GROUP BY 1
            UNION ALL
            SELECT p."employeeId", -SUM(p."amount") FROM "salary_payments" p
             WHERE NOT EXISTS (SELECT 1 FROM "salary_payment_reversals" r WHERE r."paymentId" = p."id") GROUP BY 1),
          e AS (SELECT emp, SUM(amt) amt FROM exp GROUP BY 1),
          g AS (SELECT l."employeeId" emp, SUM(l."credit" - l."debit") amt FROM "journal_entry_lines" l
                  JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE c."systemKey" = 'PAYROLL_PAYABLE' GROUP BY 1)
          SELECT COALESCE(em."code", '(no employee)') code,
                 CASE WHEN COALESCE(g.amt, 0) < 0 THEN 'the balance is negative' ELSE 'the balance differs from the salary documents' END problem
            FROM e FULL JOIN g ON g.emp = e.emp LEFT JOIN "employees" em ON em."id" = COALESCE(e.emp, g.emp)
           WHERE COALESCE(e.amt, 0) <> COALESCE(g.amt, 0) OR COALESCE(g.amt, 0) < 0`,
    describe: (r) => `${r.code}: ${r.problem}`,
  },
  {
    name: "Salary sheet lines follow net = gross + allowances − deductions and their components; posted sheets' journals equal their lines, dated the month's last day",
    sql: `SELECT s."sheetNo", em."code", 'the line does not equal its components' problem
            FROM "salary_sheet_lines" l JOIN "salary_sheets" s ON s."id" = l."sheetId" JOIN "employees" em ON em."id" = l."employeeId"
           WHERE l."net" <> l."gross" + l."allowances" - l."deductions" OR l."net" < 0
              OR l."allowances" <> COALESCE((SELECT SUM("amount") FROM "salary_sheet_line_components" WHERE "lineId" = l."id" AND "type" = 'ALLOWANCE'), 0)
              OR l."deductions" <> COALESCE((SELECT SUM("amount") FROM "salary_sheet_line_components" WHERE "lineId" = l."id" AND "type" = 'DEDUCTION'), 0)
          UNION ALL
          SELECT s."sheetNo", NULL, 'the salary journal does not match the sheet (source, date, Dr 6100 / Cr 2410 per employee)'
            FROM "salary_sheets" s JOIN "journal_entries" j ON j."id" = s."journalEntryId"
           WHERE s."status" IN ('POSTED', 'REVERSED') AND (
                 j."source" <> 'SALARY' OR j."sourceId" IS DISTINCT FROM s."id" OR j."date" <> s."periodEnd"
              OR j."totalDebit" <> (SELECT COALESCE(SUM("net"), 0) FROM "salary_sheet_lines" WHERE "sheetId" = s."id")
              OR EXISTS ((SELECT "employeeId", "net" FROM "salary_sheet_lines" WHERE "sheetId" = s."id" AND "net" > 0
                          EXCEPT ALL
                          SELECT jl."employeeId", jl."debit" FROM "journal_entry_lines" jl JOIN "chart_of_accounts" c ON c."id" = jl."accountId"
                           WHERE jl."journalEntryId" = j."id" AND c."systemKey" = 'SALARIES_EXPENSE')
                         UNION ALL
                         (SELECT jl."employeeId", jl."credit" FROM "journal_entry_lines" jl JOIN "chart_of_accounts" c ON c."id" = jl."accountId"
                           WHERE jl."journalEntryId" = j."id" AND c."systemKey" = 'PAYROLL_PAYABLE'
                          EXCEPT ALL
                          SELECT "employeeId", "net" FROM "salary_sheet_lines" WHERE "sheetId" = s."id" AND "net" > 0))
              OR (SELECT COUNT(*) FROM "journal_entry_lines" WHERE "journalEntryId" = j."id")
                 <> 2 * (SELECT COUNT(*) FROM "salary_sheet_lines" WHERE "sheetId" = s."id" AND "net" > 0))`,
    describe: (r) => `${r.sheetNo}${r.code ? ` (${r.code})` : ""}: ${r.problem}`,
  },
  {
    // P4, P7, S7, S10b.
    name: "Every posted salary sheet was approved, from the next month's 1st, by a second person holding salary:APPROVE who neither made the sheet nor is on it",
    sql: `SELECT s."sheetNo",
                 CASE WHEN a."id" IS NULL OR a."status" <> 'APPROVED' OR a."type" <> 'SALARY_SHEET' OR a."entityId" <> s."id" THEN 'no approved salary sheet request of its own'
                      WHEN a."decidedById" IS DISTINCT FROM s."approvedById" OR a."decidedById" = a."requestedById" THEN 'not decided by a second person'
                      WHEN s."approvedById" IN (s."createdById", s."calculatedById", s."submittedById")
                        OR EXISTS (SELECT 1 FROM "salary_sheet_editors" x WHERE x."sheetId" = s."id" AND x."userId" = s."approvedById") THEN 'approved by a maker (S7)'
                      WHEN EXISTS (SELECT 1 FROM "salary_sheet_lines" l WHERE l."sheetId" = s."id" AND l."employeeId" = dms_employee_of_user(s."approvedById")) THEN 'approved by a user on the sheet (S10b)'
                      WHEN (s."approvedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Dhaka')::date <= s."periodEnd" THEN 'approved before the month ended (P7)'
                      ELSE 'the journal names another approval' END problem
            FROM "salary_sheets" s LEFT JOIN "approval_requests" a ON a."id" = s."approvalId"
            LEFT JOIN "journal_entries" j ON j."id" = s."journalEntryId"
           WHERE s."status" IN ('POSTED', 'REVERSED') AND (
                 a."id" IS NULL OR a."status" <> 'APPROVED' OR a."type" <> 'SALARY_SHEET' OR a."entityId" <> s."id"
              OR a."decidedById" IS DISTINCT FROM s."approvedById" OR a."decidedById" = a."requestedById"
              OR s."approvedById" IN (s."createdById", s."calculatedById", s."submittedById")
              OR EXISTS (SELECT 1 FROM "salary_sheet_editors" x WHERE x."sheetId" = s."id" AND x."userId" = s."approvedById")
              OR EXISTS (SELECT 1 FROM "salary_sheet_lines" l WHERE l."sheetId" = s."id" AND l."employeeId" = dms_employee_of_user(s."approvedById"))
              OR (s."approvedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Dhaka')::date <= s."periodEnd"
              OR j."approvalRequestId" IS DISTINCT FROM s."approvalId")
          UNION ALL
          SELECT a."id", 'an approved salary sheet request whose sheet is not posted (P4)'
            FROM "approval_requests" a
           WHERE a."type" = 'SALARY_SHEET' AND a."status" = 'APPROVED'
             AND NOT EXISTS (SELECT 1 FROM "salary_sheets" s WHERE s."approvalId" = a."id" AND s."status" IN ('POSTED', 'REVERSED'))`,
    describe: (r) => `${r.sheetNo}: ${r.problem}`,
  },
  {
    name: "Salary payments: one matching journal each, on a posted sheet line, dated on or after the month's end, never above the line's net, never recorded by the payee's own login",
    sql: `SELECT p."paymentNo",
                 CASE WHEN s."status" <> 'POSTED' THEN 'the sheet is not posted'
                      WHEN p."employeeId" <> l."employeeId" THEN 'paid to another employee than the line''s'
                      WHEN p."date" < s."periodEnd" THEN 'dated before the salary month''s last day'
                      WHEN dms_employee_of_user(p."createdById") = p."employeeId" THEN 'recorded by the payee''s own login (S10b)'
                      WHEN dms_salary_line_paid(l."id") > l."net" THEN 'the line is paid above its net (S6)'
                      ELSE 'the journal does not match the payment (Dr 2410 / Cr money account, employee on both lines)' END problem
            FROM "salary_payments" p JOIN "salary_sheet_lines" l ON l."id" = p."sheetLineId" JOIN "salary_sheets" s ON s."id" = l."sheetId"
            JOIN "accounts" m ON m."id" = p."moneyAccountId" JOIN "journal_entries" j ON j."id" = p."journalEntryId"
           WHERE s."status" <> 'POSTED' OR p."employeeId" <> l."employeeId" OR p."date" < s."periodEnd"
              OR dms_employee_of_user(p."createdById") = p."employeeId" OR dms_salary_line_paid(l."id") > l."net"
              OR j."source" <> 'SALARY_PAYMENT' OR j."sourceId" IS DISTINCT FROM p."id" OR j."date" <> p."date" OR j."totalDebit" <> p."amount"
              OR (SELECT COUNT(*) FROM "journal_entry_lines" WHERE "journalEntryId" = j."id") <> 2
              OR NOT EXISTS (SELECT 1 FROM "journal_entry_lines" jl JOIN "chart_of_accounts" c ON c."id" = jl."accountId"
                              WHERE jl."journalEntryId" = j."id" AND c."systemKey" = 'PAYROLL_PAYABLE' AND jl."debit" = p."amount" AND jl."employeeId" = p."employeeId")
              OR NOT EXISTS (SELECT 1 FROM "journal_entry_lines" jl
                              WHERE jl."journalEntryId" = j."id" AND jl."accountId" = m."coaId" AND jl."credit" = p."amount" AND jl."employeeId" = p."employeeId")`,
    describe: (r) => `${r.paymentNo}: ${r.problem}`,
  },
  {
    // S9, S10, P5, Q1, Q3.
    name: "Salary payment reversals: mirror journal; above the limit approved by a second person; never by the recorder or the payee's login",
    sql: `WITH r AS (
            SELECT r.*, p."createdById" recorder, p."employeeId" payee, p."amount", p."journalEntryId" pje, a."decidedById" decider,
                   COALESCE((SELECT CASE WHEN (a."before"->'posting.journalApprovalThreshold') #>> '{}' ~ '^\\d+(\\.\\d{1,2})?$'
                                         THEN ((a."before"->'posting.journalApprovalThreshold') #>> '{}')::numeric ELSE 50000 END
                               FROM "audit_logs" a
                              WHERE a."action" = 'UPDATE_SETTINGS' AND a."entity" = 'SystemSetting'
                                AND a."after" ? 'posting.journalApprovalThreshold' AND a."createdAt" > r."createdAt"
                              ORDER BY a."createdAt" LIMIT 1), dms_approval_threshold()) lim
              FROM "salary_payment_reversals" r JOIN "salary_payments" p ON p."id" = r."paymentId"
              LEFT JOIN "approval_requests" a ON a."id" = r."approvalId")
          SELECT r."reversalNo",
                 CASE WHEN NOT EXISTS (SELECT 1 FROM "journal_entries" j WHERE j."id" = r."journalEntryId" AND j."source" = 'REVERSAL' AND j."reversalOfId" = r.pje)
                        THEN 'not the mirror reversal of the payment''s journal'
                      WHEN r."createdById" = r.recorder OR r.decider = r.recorder THEN 'reversed or approved by the payment''s recorder (P5, Q1)'
                      WHEN dms_employee_of_user(r."createdById") = r.payee OR dms_employee_of_user(r.decider) = r.payee THEN 'reversed or approved by the payee''s login (Q3)'
                      WHEN r."approvalId" IS NULL THEN 'above the limit without an approval request'
                      ELSE 'its approval is not an approved SALARY_PAYMENT_REVERSAL request for this payment decided by a second person' END problem
            FROM r
           WHERE NOT EXISTS (SELECT 1 FROM "journal_entries" j WHERE j."id" = r."journalEntryId" AND j."source" = 'REVERSAL' AND j."reversalOfId" = r.pje)
              OR r."createdById" = r.recorder OR r.decider = r.recorder
              OR dms_employee_of_user(r."createdById") = r.payee OR dms_employee_of_user(r.decider) = r.payee
              OR (r."approvalId" IS NULL AND r."amount" > r.lim)
              OR (r."approvalId" IS NOT NULL AND NOT dms_approval_ok(r."approvalId", 'SALARY_PAYMENT_REVERSAL', ARRAY[r."paymentId"], false))`,
    describe: (r) => `${r.reversalNo}: ${r.problem}`,
  },
  {
    // S8, P1, P3, O1.
    name: "Salary sheet reversals: mirror journal, sheet reversed, never after a payment; above the limit approved by a second person; direct ones not by the sheet's approver; never reversed or approved by a user on the sheet (OD-1)",
    sql: `WITH r AS (
            SELECT r.*, s."status"::text st, s."approvedById" poster, s."journalEntryId" sje, j."totalDebit" total,
                   COALESCE((SELECT CASE WHEN (a."before"->'posting.journalApprovalThreshold') #>> '{}' ~ '^\\d+(\\.\\d{1,2})?$'
                                         THEN ((a."before"->'posting.journalApprovalThreshold') #>> '{}')::numeric ELSE 50000 END
                               FROM "audit_logs" a
                              WHERE a."action" = 'UPDATE_SETTINGS' AND a."entity" = 'SystemSetting'
                                AND a."after" ? 'posting.journalApprovalThreshold' AND a."createdAt" > r."createdAt"
                              ORDER BY a."createdAt" LIMIT 1), dms_approval_threshold()) lim
              FROM "salary_sheet_reversals" r JOIN "salary_sheets" s ON s."id" = r."sheetId" JOIN "journal_entries" j ON j."id" = s."journalEntryId")
          SELECT r."reversalNo",
                 CASE WHEN r.st <> 'REVERSED' THEN 'the sheet is not marked reversed'
                      WHEN NOT EXISTS (SELECT 1 FROM "journal_entries" j WHERE j."id" = r."journalEntryId" AND j."source" = 'REVERSAL' AND j."reversalOfId" = r.sje)
                        THEN 'not the mirror reversal of the sheet''s journal'
                      WHEN EXISTS (SELECT 1 FROM "salary_payments" p JOIN "salary_sheet_lines" l ON l."id" = p."sheetLineId" WHERE l."sheetId" = r."sheetId")
                        THEN 'the sheet had a payment (P3)'
                      WHEN dms_salary_user_on_sheet(r."createdById", r."sheetId") THEN 'reversed by a user on the sheet (S10b, OD-1)'
                      WHEN r."approvalId" IS NOT NULL AND EXISTS (SELECT 1 FROM "approval_requests" a WHERE a."id" = r."approvalId" AND dms_salary_user_on_sheet(a."decidedById", r."sheetId"))
                        THEN 'its reversal was approved by a user on the sheet (S10b, OD-1)'
                      WHEN r."approvalId" IS NULL AND r."createdById" = r.poster THEN 'reversed directly by the sheet''s approver'
                      WHEN r."approvalId" IS NULL THEN 'above the limit without an approval request'
                      ELSE 'its approval is not an approved SALARY_SHEET_REVERSAL request for this sheet decided by a second person' END problem
            FROM r
           WHERE r.st <> 'REVERSED'
              OR NOT EXISTS (SELECT 1 FROM "journal_entries" j WHERE j."id" = r."journalEntryId" AND j."source" = 'REVERSAL' AND j."reversalOfId" = r.sje)
              OR EXISTS (SELECT 1 FROM "salary_payments" p JOIN "salary_sheet_lines" l ON l."id" = p."sheetLineId" WHERE l."sheetId" = r."sheetId")
              OR dms_salary_user_on_sheet(r."createdById", r."sheetId")
              OR (r."approvalId" IS NOT NULL AND EXISTS (SELECT 1 FROM "approval_requests" a WHERE a."id" = r."approvalId" AND dms_salary_user_on_sheet(a."decidedById", r."sheetId")))
              OR (r."approvalId" IS NULL AND (r.total > r.lim OR r."createdById" = r.poster))
              OR (r."approvalId" IS NOT NULL AND NOT dms_approval_ok(r."approvalId", 'SALARY_SHEET_REVERSAL', ARRAY[r."sheetId"], false))
          UNION ALL
          SELECT s."sheetNo", 'reversed without a sheet reversal document' FROM "salary_sheets" s
           WHERE s."status" = 'REVERSED' AND NOT EXISTS (SELECT 1 FROM "salary_sheet_reversals" r WHERE r."sheetId" = s."id")`,
    describe: (r) => `${r.reversalNo}: ${r.problem}`,
  },
  {
    // Q2 (6a) and P2 (6b): an employee inactive without an exit date is only one recorded as such by migration
    // 20261220001000 (a legacy row, kept as it was); none of them has a salary structure.
    name: "Every inactive employee has an exit date unless recorded as legacy (P2), and none inactive without one has a salary structure (Q2)",
    sql: `SELECT e."code", 'inactive without an exit date and not a recorded legacy row' AS problem
            FROM "employees" e
           WHERE e."status" = 'INACTIVE' AND e."exitDate" IS NULL
             AND NOT EXISTS (SELECT 1 FROM "employee_p2_legacy_inactive" l WHERE l."employeeId" = e."id")
          UNION ALL
          SELECT e."code", 'a structure from ' || to_char(st."effectiveFrom", 'MM-YYYY') || ' while inactive without an exit date'
            FROM "employee_salary_structures" st JOIN "employees" e ON e."id" = st."employeeId"
           WHERE e."status" = 'INACTIVE' AND e."exitDate" IS NULL`,
    describe: (r) => `${r.code}: ${r.problem}`,
  },
  {
    name: "Staff and salary are protected by the database: guards, commit checks and no-truncate in place; 6100 and 2410 are the salary system accounts",
    sql: `WITH need(tbl, name) AS (VALUES
              ('employees', 'employees_guard'), ('employees', 'dms_no_truncate'),
              ('employee_p2_legacy_inactive', 'employee_p2_legacy_inactive_guard'), ('employee_p2_legacy_inactive', 'dms_no_truncate'),
              ('employee_salary_structures', 'employee_salary_structures_guard'), ('employee_salary_structures', 'dms_no_truncate'),
              ('employee_salary_structure_components', 'employee_salary_structure_components_guard'), ('employee_salary_structure_components', 'dms_no_truncate'),
              ('salary_sheets', 'salary_sheets_guard'), ('salary_sheets', 'salary_sheets_check'), ('salary_sheets', 'dms_no_truncate'),
              ('salary_sheet_editors', 'salary_sheet_editors_guard'), ('salary_sheet_editors', 'dms_no_truncate'),
              ('salary_sheet_lines', 'salary_sheet_lines_guard'), ('salary_sheet_lines', 'salary_sheet_lines_sums'), ('salary_sheet_lines', 'dms_no_truncate'),
              ('salary_sheet_line_components', 'salary_sheet_line_components_guard'), ('salary_sheet_line_components', 'salary_sheet_line_components_sums'),
              ('salary_sheet_line_components', 'dms_no_truncate'),
              ('salary_payments', 'salary_payments_guard'), ('salary_payments', 'salary_payments_journal'), ('salary_payments', 'dms_no_truncate'),
              ('salary_sheet_reversals', 'salary_sheet_reversals_guard'), ('salary_sheet_reversals', 'salary_sheet_reversals_check'), ('salary_sheet_reversals', 'dms_no_truncate'),
              ('salary_payment_reversals', 'salary_payment_reversals_guard'), ('salary_payment_reversals', 'dms_no_truncate'),
              ('journal_entry_lines', 'jel_salary_lines'), ('journal_entries', 'jes_salary_document'), ('approval_requests', 'approval_requests_salary_sheet'),
              ('salary_sheet_reversals', 'salary_sheet_reversals_own_line'), ('salary_payments', 'salary_payments_a_sheet_lock'),
              ('approval_requests', 'approval_requests_salary_sheet_reversal_own_line'))
          SELECT 'trigger ' || n.name || ' on ' || n.tbl AS problem FROM need n
           WHERE NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = to_regclass('"' || n.tbl || '"') AND g.tgname = n.name AND g.tgenabled <> 'D')
          UNION ALL
          SELECT 'system account ' || k.key || ' (' || k.code || ')' FROM (VALUES ('SALARIES_EXPENSE', '6100', 'EXPENSE'), ('PAYROLL_PAYABLE', '2410', 'LIABILITY')) k(key, code, type)
           WHERE NOT EXISTS (SELECT 1 FROM "chart_of_accounts" c WHERE c."systemKey" = k.key AND c."code" = k.code AND c."type"::text = k.type
                               AND c."isSystem" AND NOT c."isGroup" AND c."isActive")`,
    describe: (r) => `${r.problem} is missing or disabled`,
  },
  {
    name: "Messages: sent ones have a time and reference, failed ones a reason, attempts within the limit; each reminder batch's count equals its messages",
    sql: `SELECT 'message ' || m."id" || ' (' || m."status"::text || ')' AS problem FROM "sms_logs" m
           WHERE (m."status" = 'SENT' AND (m."sentAt" IS NULL OR m."providerRef" IS NULL OR m."attempts" < 1))
              OR (m."status" <> 'SENT' AND m."sentAt" IS NOT NULL)
              OR (m."status" = 'FAILED' AND (m."error" IS NULL OR m."attempts" < 1))
              OR ((m."status" = 'SENDING') <> (m."claimedAt" IS NOT NULL))
              OR m."attempts" > m."attemptLimit" OR m."attemptLimit" < 5
              OR m."templateCode" IS DISTINCT FROM m."event"::text OR m."dedupKey" NOT LIKE m."event"::text || ':%'
              OR NOT ((m."event" = 'LOW_STOCK' AND m."userId" IS NOT NULL AND m."customerId" IS NULL AND m."batchId" IS NULL)
                   OR (m."event" = 'PAYMENT_RECEIVED' AND m."customerId" IS NOT NULL AND m."userId" IS NULL AND m."batchId" IS NULL)
                   OR (m."event" = 'DUE_REMINDER' AND m."customerId" IS NOT NULL AND m."userId" IS NULL AND m."batchId" IS NOT NULL))
          UNION ALL
          SELECT 'reminder batch ' || b."batchNo" || ': ' || b."queuedCount" || ' queued, ' || COUNT(m."id") || ' messages'
            FROM "message_batches" b LEFT JOIN "sms_logs" m ON m."batchId" = b."id"
           GROUP BY b."id" HAVING COUNT(m."id") <> b."queuedCount"`,
    describe: (r) => String(r.problem),
  },
  {
    name: "Messaging is protected by the database: guards, no-truncate and the unique message key in place; one template per event and channel",
    sql: `WITH need(tbl, name) AS (VALUES
              ('sms_logs', 'sms_logs_guard'), ('sms_logs', 'dms_no_truncate'),
              ('message_batches', 'message_batches_guard'), ('message_batches', 'dms_no_truncate'),
              ('message_templates', 'message_templates_guard'), ('message_templates', 'dms_no_truncate'))
          SELECT 'trigger ' || n.name || ' on ' || n.tbl || ' is missing or disabled' AS problem FROM need n
           WHERE NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = to_regclass('"' || n.tbl || '"') AND g.tgname = n.name AND g.tgenabled <> 'D')
          UNION ALL
          SELECT 'unique index sms_logs_dedupKey_key is missing'
           WHERE NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indexrelid = to_regclass('"sms_logs_dedupKey_key"') AND i.indisunique)
          UNION ALL
          SELECT 'template ' || e.event || ' / ' || c.channel || ' is missing'
            FROM unnest(enum_range(NULL::"MessageEvent")) e(event) CROSS JOIN unnest(enum_range(NULL::"Channel")) c(channel)
           WHERE NOT EXISTS (SELECT 1 FROM "message_templates" t WHERE t."event" = e.event AND t."channel" = c.channel)`,
    describe: (r) => String(r.problem),
  },
  // ---- Phase 5 Step 9: field cash, assignments and opt-outs (docs/PHASE5_STEP9_PLAN.md §3, V1–V8) ----
  {
    name: "SR Receivable (1250) per SR / DSR equals posted field collections − deposits − write-offs − offsets, and is never negative",
    sql: `WITH d AS (
            SELECT "entryRepId" rep, "amount" amt FROM "field_collections" WHERE "status" = 'POSTED'
            UNION ALL SELECT "repId", -"amount" FROM "sr_deposits" WHERE "status" = 'POSTED'
            UNION ALL SELECT w."repId", -w."amount" FROM "sr_write_offs" w
                       WHERE w."status" = 'POSTED' AND NOT EXISTS (SELECT 1 FROM "sr_adjustment_reversals" r WHERE r."writeOffId" = w."id")
            UNION ALL SELECT c."repId", -c."amount" FROM "commission_offsets" c
                       WHERE c."status" = 'POSTED' AND NOT EXISTS (SELECT 1 FROM "sr_adjustment_reversals" r WHERE r."offsetId" = c."id")),
          docs AS (SELECT rep, SUM(amt) amt FROM d GROUP BY rep),
          gl AS (SELECT l."salesRepId" rep, SUM(l."debit" - l."credit") amt FROM "journal_entry_lines" l
                   JOIN "chart_of_accounts" c ON c."id" = l."accountId" WHERE c."systemKey" = 'SR_RECEIVABLE' GROUP BY 1)
          SELECT COALESCE(s."code", '(no SR/DSR)') code, COALESCE(gl.amt, 0)::text gl, COALESCE(docs.amt, 0)::text docs
            FROM gl FULL JOIN docs ON docs.rep = gl.rep LEFT JOIN "sales_representatives" s ON s."id" = COALESCE(gl.rep, docs.rep)
           WHERE COALESCE(gl.amt, 0) <> COALESCE(docs.amt, 0) OR COALESCE(gl.amt, 0) < 0`,
    describe: (r) => `${r.code}: ledger ${r.gl}, documents ${r.docs}`,
  },
  {
    name: "Field collections: a posted one has one receipt, Dr SR Receivable (its rep) / Cr AR (its customer), and another user posted it; no other receipt lacks a money account; a cancelled one names who, when and why",
    sql: `WITH j AS (
            SELECT l."journalEntryId" id, COUNT(*) n,
                   SUM(l."debit") FILTER (WHERE c."systemKey" = 'SR_RECEIVABLE') dr, MIN(l."salesRepId") FILTER (WHERE c."systemKey" = 'SR_RECEIVABLE') rep,
                   SUM(l."credit") FILTER (WHERE c."systemKey" = 'AR') cr, MIN(l."customerId") FILTER (WHERE c."systemKey" = 'AR') cust
              FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
             WHERE l."journalEntryId" IN (SELECT p."journalEntryId" FROM "field_collections" f JOIN "sales_payments" p ON p."id" = f."paymentId")
             GROUP BY 1)
          SELECT f."entryNo" no,
                 CASE WHEN f."status" IN ('PENDING', 'CANCELLED') AND f."paymentId" IS NOT NULL THEN 'not posted, but has a receipt'
                      WHEN f."status" = 'CANCELLED' THEN 'cancelled without who, when or why'
                      WHEN p."id" IS NULL THEN 'posted without a receipt'
                      WHEN f."postedById" IS NULL OR f."postedAt" IS NULL OR f."postedById" = f."createdById" THEN 'not posted by a second user'
                      WHEN (p."status" = 'REVERSED') <> (f."status" = 'REVERSED') THEN 'its receipt is ' || lower(p."status"::text)
                      WHEN p."customerId" <> f."customerId" OR p."amount" <> f."amount" OR p."moneyAccountId" IS NOT NULL
                        OR p."collectedByRepId" IS DISTINCT FROM f."entryRepId" THEN 'its receipt differs in customer, amount, SR / DSR or money account'
                      ELSE 'its journal is not Dr SR Receivable (its rep) / Cr AR (its customer) for its amount' END problem
            FROM "field_collections" f
            LEFT JOIN "sales_payments" p ON p."id" = f."paymentId"
            LEFT JOIN "journal_entries" e ON e."id" = p."journalEntryId"
            LEFT JOIN j ON j.id = p."journalEntryId"
           WHERE (f."status" IN ('PENDING', 'CANCELLED') AND f."paymentId" IS NOT NULL)
              OR (f."status" = 'CANCELLED' AND (f."cancelledById" IS NULL OR f."cancelledAt" IS NULL OR btrim(COALESCE(f."cancelReason", '')) = ''))
              OR (f."status" IN ('POSTED', 'REVERSED') AND (
                    p."id" IS NULL OR f."postedById" IS NULL OR f."postedAt" IS NULL OR f."postedById" = f."createdById"
                    OR (p."status" = 'REVERSED') <> (f."status" = 'REVERSED')
                    OR p."customerId" <> f."customerId" OR p."amount" <> f."amount" OR p."moneyAccountId" IS NOT NULL OR p."collectedByRepId" IS DISTINCT FROM f."entryRepId"
                    OR e."source" IS DISTINCT FROM 'SR_COLLECTION' OR j.n IS DISTINCT FROM 2 OR j.dr IS DISTINCT FROM f."amount" OR j.cr IS DISTINCT FROM f."amount"
                    OR j.rep IS DISTINCT FROM f."entryRepId" OR j.cust IS DISTINCT FROM f."customerId"))
          UNION ALL
          SELECT p."receiptNo", 'a receipt without a money account that is no field collection' FROM "sales_payments" p
           WHERE p."moneyAccountId" IS NULL AND NOT EXISTS (SELECT 1 FROM "field_collections" f WHERE f."paymentId" = p."id")`,
    describe: (r) => `${r.no}: ${r.problem}`,
  },
  {
    name: "SR / DSR deposits: one matching journal each, Dr its money account / Cr SR Receivable (its rep), same date and amount",
    sql: `SELECT d."depositNo" no, d."amount"::text amt FROM "sr_deposits" d
            JOIN "accounts" m ON m."id" = d."moneyAccountId"
            LEFT JOIN "journal_entries" e ON e."id" = d."journalEntryId"
           WHERE e."id" IS NULL OR e."source" <> 'SR_DEPOSIT' OR e."sourceId" IS DISTINCT FROM d."id" OR e."date" <> d."date" OR e."totalDebit" <> d."amount"
              OR (SELECT COUNT(*) FROM "journal_entry_lines" l WHERE l."journalEntryId" = e."id") <> 2
              OR NOT EXISTS (SELECT 1 FROM "journal_entry_lines" l WHERE l."journalEntryId" = e."id" AND l."accountId" = m."coaId" AND l."debit" = d."amount")
              OR NOT EXISTS (SELECT 1 FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
                              WHERE l."journalEntryId" = e."id" AND c."systemKey" = 'SR_RECEIVABLE' AND l."credit" = d."amount" AND l."salesRepId" = d."repId")`,
    describe: (r) => `${r.no} for ${r.amt}: its journal does not match`,
  },
  {
    // As for write-off / offset reversals: the limit in force when the reversal was made. The original poster may approve
    // another user's request (O1). That the users held the permissions is enforced by the database when the row is written.
    name: "Field collection and deposit reversals: mirror journal and a reason; above the approval limit approved by a second person; direct ones not by the poster",
    sql: `WITH o AS (
            SELECT f."id", f."entryNo" no, 'FIELD_COLLECTION_REVERSAL' t, f."status"::text st, f."amount", f."postedById" poster, p."journalEntryId" je,
                   f."reversedById" by_, f."reversedAt" at_, f."reversalReason" why, f."reversalApprovalId" appr, f."reversalEntryId" rje
              FROM "field_collections" f LEFT JOIN "sales_payments" p ON p."id" = f."paymentId"
            UNION ALL
            SELECT d."id", d."depositNo", 'SR_DEPOSIT_REVERSAL', d."status"::text, d."amount", d."createdById", d."journalEntryId",
                   d."reversedById", d."reversedAt", d."reversalReason", d."reversalApprovalId", d."reversalEntryId" FROM "sr_deposits" d),
          r AS (SELECT o.*, oe."status"::text oest, e."source"::text src, e."reversalOfId" rof, e."totalDebit" tot, e."approvalRequestId" jappr,
                       CASE WHEN o.st = 'REVERSED' THEN ${limitAt("o.at_")} END lim
                  FROM o LEFT JOIN "journal_entries" oe ON oe."id" = o.je LEFT JOIN "journal_entries" e ON e."id" = o.rje),
          x AS (SELECT no, "amount",
                 CASE WHEN st <> 'REVERSED' AND (rje IS NOT NULL OR by_ IS NOT NULL OR oest = 'REVERSED') THEN 'its journal is reversed, the document is not'
                      WHEN st <> 'REVERSED' THEN NULL
                      WHEN by_ IS NULL OR at_ IS NULL OR btrim(COALESCE(why, '')) = '' THEN 'reversed without who, when or why'
                      WHEN src IS DISTINCT FROM 'REVERSAL' OR rof IS DISTINCT FROM je OR tot IS DISTINCT FROM "amount" OR oest IS DISTINCT FROM 'REVERSED' THEN 'its reversal entry is not the mirror of its own entry'
                      WHEN appr IS NULL AND "amount" > lim THEN 'reversed above the limit without an approval request'
                      WHEN appr IS NULL AND by_ = poster THEN 'reversed directly by the user who posted it'
                      WHEN appr IS NOT NULL AND appr IS DISTINCT FROM jappr THEN 'the reversal entry names another approval'
                      WHEN appr IS NOT NULL AND NOT dms_approval_ok(appr, t, ARRAY["id"], false) THEN 'its approval is not an approved request for this document decided by a second person'
                 END problem FROM r)
          SELECT no, "amount"::text amt, problem FROM x WHERE problem IS NOT NULL`,
    describe: (r) => `${r.no} for ${r.amt}: ${r.problem}`,
  },
  {
    name: "Every posted write-off / commission offset was approved by a second person; journal Dr 6860 (write-off) or Dr Commission Payable of the rep (offset) / Cr SR Receivable of the rep",
    sql: `WITH o AS (
            SELECT w."id", w."writeOffNo" no, w."date", w."repId", w."amount", w."approvalId" appr, w."decidedById" by_, w."journalEntryId" je,
                   'SR_SHORTAGE_WRITE_OFF' t, 'SR_WRITE_OFF' src, 'SR_SHORTAGE_WRITE_OFF' k FROM "sr_write_offs" w WHERE w."status" = 'POSTED'
            UNION ALL
            SELECT c."id", c."offsetNo", c."date", c."repId", c."amount", c."approvalId", c."decidedById", c."journalEntryId",
                   'COMMISSION_OFFSET', 'COMMISSION_OFFSET', 'COMMISSION_PAYABLE' FROM "commission_offsets" c WHERE c."status" = 'POSTED'),
          x AS (SELECT o.no, o."amount",
                 CASE WHEN o.appr IS NULL OR NOT dms_approval_ok(o.appr, o.t, ARRAY[o."id"], false)
                        OR NOT EXISTS (SELECT 1 FROM "approval_requests" a WHERE a."id" = o.appr AND a."decidedById" = o.by_) THEN 'it has no approved request for this document decided by a second person'
                      WHEN e."id" IS NULL OR e."source"::text <> o.src OR e."sourceId" IS DISTINCT FROM o."id" OR e."totalDebit" <> o."amount"
                        OR (SELECT COUNT(*) FROM "journal_entry_lines" l WHERE l."journalEntryId" = e."id") <> 2
                        OR NOT EXISTS (SELECT 1 FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
                                        WHERE l."journalEntryId" = e."id" AND c."systemKey" = o.k AND l."debit" = o."amount" AND (o.k <> 'COMMISSION_PAYABLE' OR l."salesRepId" = o."repId"))
                        OR NOT EXISTS (SELECT 1 FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
                                        WHERE l."journalEntryId" = e."id" AND c."systemKey" = 'SR_RECEIVABLE' AND l."credit" = o."amount" AND l."salesRepId" = o."repId")
                      THEN 'its journal does not match' END problem
                  FROM o LEFT JOIN "journal_entries" e ON e."id" = o.je)
          SELECT no, "amount"::text amt, problem FROM x WHERE problem IS NOT NULL`,
    describe: (r) => `${r.no} for ${r.amt}: ${r.problem}`,
  },
  {
    // Invoices posted before the Phase 5 assignments existed kept the SR / DSR chosen by hand and are left out. One minute of
    // tolerance: an invoice's posting time comes from the application, an assignment's from the moment it is written.
    name: "Customer assignments: one SR / DSR at a time, never the Walk-in Customer; invoices and field collections carry the customer's SR / DSR of their posting",
    sql: `WITH a AS (SELECT "id", "customerId", "repId", "startedAt" s, COALESCE("endedAt", 'infinity'::timestamp) e FROM "customer_rep_assignments"),
          since AS (SELECT MIN("finished_at") AT TIME ZONE 'UTC' t FROM "_prisma_migrations" WHERE "migration_name" = '20261220000200_phase5_sr_management'),
          docs AS (SELECT s."invoiceNo" no, s."customerId", s."salesRepId" rep, s."postedAt" t FROM "sales" s, since
                    WHERE s."status" <> 'DRAFT' AND s."postedAt" > since.t
                   UNION ALL
                   SELECT "entryNo", "customerId", "entryRepId", "postedAt" FROM "field_collections" WHERE "postedAt" IS NOT NULL)
          SELECT 'customer ' || c."code" || ': two SR / DSRs at the same time' problem FROM a x
            JOIN a y ON y."customerId" = x."customerId" AND y."id" > x."id" AND x.s < y.e AND y.s < x.e JOIN "customers" c ON c."id" = x."customerId"
          UNION ALL
          SELECT 'the Walk-in Customer has an SR / DSR' FROM a JOIN "customers" c ON c."id" = a."customerId" WHERE c."isWalkIn"
          UNION ALL
          SELECT d.no || ': its SR / DSR was not the customer''s when it was posted' FROM docs d
           WHERE CASE WHEN d.rep IS NOT NULL
                      THEN NOT EXISTS (SELECT 1 FROM a WHERE a."customerId" = d."customerId" AND a."repId" = d.rep AND a.s <= d.t + interval '1 minute' AND a.e >= d.t - interval '1 minute')
                      ELSE EXISTS (SELECT 1 FROM a WHERE a."customerId" = d."customerId" AND a.s < d.t - interval '1 minute' AND a.e > d.t + interval '1 minute') END`,
    describe: (r) => String(r.problem),
  },
  {
    // The worker checks the opt-out right before sending (OD-32). Two minutes of tolerance for a send already under way.
    name: "No message was sent to a customer who had opted out of its channel; no stored message or template holds a configured secret",
    sql: `SELECT m."id" FROM "sms_logs" m
            CROSS JOIN LATERAL (SELECT a."after" FROM "audit_logs" a
                                 WHERE a."entity" = 'Customer' AND a."entityId" = m."customerId" AND a."after" ? 'smsOptOut'
                                   AND a."createdAt" < m."sentAt" - interval '2 minutes' ORDER BY a."createdAt" DESC LIMIT 1) c
           WHERE m."status" = 'SENT' AND (c."after" ->> CASE m."channel"::text WHEN 'SMS' THEN 'smsOptOut' ELSE 'emailOptOut' END) = 'true'`,
    describe: (r) => `message ${r.id} was sent after the customer opted out`,
    also: secretsInMessages,
  },
  {
    name: "Field cash and assignments are protected by the database: guards, no-truncate triggers, commit checks and the one-assignment index are in place",
    sql: `WITH need(tbl, name) AS (VALUES
              ('field_collections', 'field_collections_guard'), ('field_collections', 'field_collections_receipt'),
              ('sales_payments', 'sales_payments_rep'), ('sales_payments', 'sales_payments_field_check'),
              ('sr_deposits', 'sr_deposits_guard'), ('sr_deposits', 'sr_deposits_journal'),
              ('sr_write_offs', 'sr_write_offs_guard'), ('sr_write_offs', 'sr_write_offs_journal'),
              ('commission_offsets', 'commission_offsets_guard'), ('commission_offsets', 'commission_offsets_journal'),
              ('sr_adjustment_reversals', 'sr_adjustment_reversals_guard'), ('journal_entries', 'jes_sr_reversal_linked'),
              ('journal_entry_lines', 'jel_sr_receivable_floor'), ('journal_entry_lines', 'jel_rep_accounts'),
              ('customer_rep_assignments', 'customer_rep_assignments_guard'), ('sales', 'sales_rep_at_posting'),
              ('sales_representatives', 'sales_representatives_check'), ('sales_representatives', 'sales_representatives_no_delete'),
              ('field_collections', 'dms_no_truncate'), ('sr_deposits', 'dms_no_truncate'), ('sr_write_offs', 'dms_no_truncate'),
              ('commission_offsets', 'dms_no_truncate'), ('sr_adjustment_reversals', 'dms_no_truncate'), ('customer_rep_assignments', 'dms_no_truncate'))
          SELECT 'trigger ' || n.name || ' on ' || n.tbl AS problem FROM need n
           WHERE NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = to_regclass('"' || n.tbl || '"') AND g.tgname = n.name AND g.tgenabled <> 'D')
          UNION ALL
          SELECT 'constraint ' || k.name || ' on ' || k.tbl
            FROM (VALUES ('field_collections', 'fc_state'), ('sr_deposits', 'srd_reversal_link'), ('sr_write_offs', 'swo_state'), ('commission_offsets', 'cof_state')) k(tbl, name)
           WHERE NOT EXISTS (SELECT 1 FROM pg_constraint x WHERE x.conrelid = to_regclass('"' || k.tbl || '"') AND x.conname = k.name AND x.convalidated)
          UNION ALL
          SELECT 'unique index customer_rep_assignments_one_active'
           WHERE NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indexrelid = to_regclass('"customer_rep_assignments_one_active"') AND i.indisunique)`,
    describe: (r) => `${r.problem} is missing or disabled`,
  },
  {
    // Phase 6 Step 2 (OD-43): the same rule as the database's own checks at COMMIT (migration 20261224000000).
    name: "Every reversal of a Phase 2 – 4 entry belongs to its reversed document, and nothing is reversed without its entry; guards in place",
    sql: `WITH need(tbl, name) AS (VALUES
              ('journal_entries', 'jes_reversal_linked'), ('journal_entries', 'jes_reversed_has_reversal'), ('purchases', 'purchases_reversed_entry'),
              ('purchase_payments', 'purchase_payments_reversed_entry'), ('sales', 'sales_reversed_entry'), ('sales_payments', 'sales_payments_reversed_entry'))
          SELECT problem FROM dms_unlinked_reversals()
          UNION ALL
          SELECT 'trigger ' || n.name || ' on ' || n.tbl || ' is missing or disabled' FROM need n
           WHERE NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = to_regclass('"' || n.tbl || '"') AND g.tgname = n.name AND g.tgenabled <> 'D')`,
    describe: (r) => String(r.problem),
  },
  {
    // Phase 6 Step 2a (OD-50): written out here, so it does not rest on the function the guard uses.
    name: "Every reversal entry is the exact opposite of the entry it reverses (accounts, parties, amounts); guard in place",
    sql: `WITH l AS (SELECT r."id" rid, x."accountId" a, x."customerId" c, x."supplierId" s, x."salesRepId" p, x."employeeId" e, x."debit" dr, x."credit" cr, 1 n
                       FROM "journal_entries" r JOIN "journal_entry_lines" x ON x."journalEntryId" = r."id" WHERE r."reversalOfId" IS NOT NULL
                     UNION ALL
                     SELECT r."id", x."accountId", x."customerId", x."supplierId", x."salesRepId", x."employeeId", x."credit", x."debit", -1
                       FROM "journal_entries" r JOIN "journal_entry_lines" x ON x."journalEntryId" = r."reversalOfId"),
               bad AS (SELECT DISTINCT rid FROM (SELECT rid FROM l GROUP BY rid, a, c, s, p, e, dr, cr HAVING SUM(n) <> 0) z)
          SELECT r."entryNo" || ': not the exact opposite of ' || o."entryNo" AS problem
            FROM bad JOIN "journal_entries" r ON r."id" = bad.rid JOIN "journal_entries" o ON o."id" = r."reversalOfId"
          UNION ALL
          SELECT 'trigger jes_reversal_mirror on journal_entries is missing or disabled'
           WHERE NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'journal_entries'::regclass AND tgname = 'jes_reversal_mirror' AND tgenabled <> 'D')
          ORDER BY 1`,
    describe: (r) => String(r.problem),
  },
];

async function attachmentFiles(db: Client): Promise<string[]> {
  const root = path.resolve(/*turbopackIgnore: true*/ process.env.UPLOAD_DIR ?? "./storage/uploads"), found: string[] = [];
  for (const a of (await db.query(`SELECT "id", "entity", "entityId", "storagePath", "sha256" FROM "attachments" ORDER BY "createdAt", "id"`)).rows) {
    const sum = await sha256OfFile(path.join(/*turbopackIgnore: true*/ root, a.storagePath)).catch(() => null);
    if (sum !== a.sha256) found.push(`attachment ${a.id} (${a.entity} ${a.entityId}): its file is ${sum ? "changed" : "missing"}; restore it from a backup`);
  }
  return found;
}

const names = (t: string[]) => `ARRAY[${t.map((x) => `'${x}'`).join(", ")}]`;

/**
 * Checks of the installation rather than of the books: part of db:verify, not of the year-end close (OD-42).
 * They look at the role that runs them, so db:verify must use the application's DATABASE_URL, and at this server's UPLOAD_DIR.
 */
export const INSTALLATION_CHECKS: Check[] = [
  {
    name: "The application's database role only reads and writes rows, and every database function has a fixed search path",
    sql: `WITH me AS (SELECT r.rolname, r.rolsuper OR r.rolcreaterole OR r.rolbypassrls OR r.rolreplication AS strong,
                             EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND pg_has_role(r.oid, c.relowner, 'MEMBER')) AS owner
                        FROM pg_roles r WHERE r.rolname = current_user),
               t AS (SELECT c.oid, c.relname::text AS name FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p'))
          SELECT 'the role ' || rolname || ' owns the tables or has administrator rights: the application needs its own role (README, "Two database roles")' AS problem FROM me WHERE strong OR owner
          UNION ALL SELECT 'the role ' || rolname || ' may create temporary tables or schemas: run npm run db:grant' FROM me
            WHERE NOT (strong OR owner) AND (has_database_privilege(current_database(), 'TEMP') OR has_database_privilege(current_database(), 'CREATE') OR has_schema_privilege('public', 'CREATE'))
          UNION ALL SELECT 'the role ' || rolname || ' has more rights on ' || t.name || ' than it needs: run npm run db:grant' FROM me, t
            WHERE NOT (strong OR owner) AND (has_table_privilege(t.oid, 'TRUNCATE') OR has_table_privilege(t.oid, 'TRIGGER') OR has_table_privilege(t.oid, 'REFERENCES')
               OR (has_table_privilege(t.oid, 'DELETE') AND t.name <> ALL (${names(DELETE_TABLES)}))
               OR (has_table_privilege(t.oid, 'UPDATE') AND t.name = ANY (${names([...APPEND_ONLY_TABLES, ...READ_ONLY_TABLES])}))
               OR (has_table_privilege(t.oid, 'INSERT') AND t.name = ANY (${names(READ_ONLY_TABLES)})))
          UNION ALL SELECT 'the function ' || p.oid::regprocedure || ' has no fixed search path' FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f' AND NOT ('search_path=public, pg_temp' = ANY (COALESCE(p.proconfig, '{}')))
              AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
          ORDER BY 1`,
    describe: (r) => String(r.problem),
  },
  {
    name: "Every attachment belongs to a document, and its file is present and unchanged",
    sql: `SELECT a."id", a."entity", a."entityId" FROM "attachments" a
           WHERE NOT EXISTS (SELECT 1 FROM "purchases" d WHERE a."entity" = 'PURCHASE' AND d."id" = a."entityId")
             AND NOT EXISTS (SELECT 1 FROM "purchase_payments" d WHERE a."entity" = 'SUPPLIER_PAYMENT' AND d."id" = a."entityId")
             AND NOT EXISTS (SELECT 1 FROM "expenses" d WHERE a."entity" = 'EXPENSE' AND d."id" = a."entityId")
             AND NOT EXISTS (SELECT 1 FROM "incomes" d WHERE a."entity" = 'INCOME' AND d."id" = a."entityId")
             AND NOT EXISTS (SELECT 1 FROM "transactions" d WHERE a."entity" = 'VOUCHER' AND d."id" = a."entityId")
           ORDER BY 1`,
    describe: (r) => `attachment ${r.id}: its document (${r.entity} ${r.entityId}) does not exist`,
    also: attachmentFiles,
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
    for (const c of [...CHECKS, ...INSTALLATION_CHECKS]) {
      const { rows } = await db.query(c.sql);
      const problems = [...rows.map(c.describe), ...(c.also ? await c.also(db) : [])];
      results.push({ name: c.name, ok: problems.length === 0, problems });
    }
    await db.query("COMMIT");
    return results;
  } finally {
    await db.end();
  }
}

/** P5-Q20: warnings, not failing checks. */
export async function runWarnings(connectionString: string): Promise<string[]> {
  const db = new Client({ connectionString });
  let values: ParameterLogValues | null = null;
  try {
    await db.connect();
    values = (await db.query(PARAMETER_LOG_SQL)).rows[0];
  } catch {
    // reported as "could not be verified"
  } finally {
    await db.end().catch(() => undefined);
  }
  return parameterLoggingWarnings(values);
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
  for (const w of await runWarnings(url)) console.log(`WARN  ${w}`);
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
