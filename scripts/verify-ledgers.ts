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
    name: "Every commission payment has one matching journal: Dr Commission Payable (rep) / Cr its money account, same date and amount",
    sql: `SELECT p."paymentNo"
            FROM "commission_payments" p
            JOIN "accounts" m ON m."id" = p."moneyAccountId"
            LEFT JOIN "journal_entries" e ON e."id" = p."journalEntryId"
           WHERE e."id" IS NULL OR e."source" <> 'COMMISSION_PAYMENT' OR e."sourceId" IS DISTINCT FROM p."id" OR e."date" <> p."date"
              OR e."status" <> 'POSTED' OR e."totalDebit" <> p."amount"
              OR (SELECT COUNT(*) FROM "journal_entry_lines" l WHERE l."journalEntryId" = e."id") <> 2
              OR NOT EXISTS (SELECT 1 FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
                              WHERE l."journalEntryId" = e."id" AND c."systemKey" = 'COMMISSION_PAYABLE' AND l."salesRepId" = p."repId" AND l."debit" = p."amount")
              OR NOT EXISTS (SELECT 1 FROM "journal_entry_lines" l
                              WHERE l."journalEntryId" = e."id" AND l."accountId" = m."coaId" AND l."credit" = p."amount")`,
    describe: (r) => `${r.paymentNo}: its journal entry does not match the payment`,
  },
  {
    // D10 / R1: Commission Payable moves only by posted statements, payments, posted offsets and offset reversals.
    name: "Commission Payable (2300) per SR / DSR equals posted statements − payments − posted offsets + offset reversals",
    sql: `WITH docs AS (
            SELECT "journalEntryId" je FROM "commission_statements" WHERE "status" = 'POSTED' AND "journalEntryId" IS NOT NULL
            UNION ALL SELECT "journalEntryId" FROM "commission_payments"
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
