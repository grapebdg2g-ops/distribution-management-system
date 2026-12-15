-- AlterTable
ALTER TABLE "purchase_costs" ADD COLUMN     "paidFromAccountId" TEXT;

-- AlterTable
ALTER TABLE "purchase_items" ADD COLUMN     "landedValue" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "netValue" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- DropIndex
DROP INDEX "purchases_supplierId_supplierInvoiceNo_key";

-- CreateIndex
CREATE INDEX "purchases_supplierId_supplierInvoiceNo_idx" ON "purchases"("supplierId", "supplierInvoiceNo");

-- AddForeignKey
ALTER TABLE "purchase_costs" ADD CONSTRAINT "purchase_costs_paidFromAccountId_fkey" FOREIGN KEY ("paidFromAccountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------- Phase 2: inventory & purchases (hand-written) --------------------

-- Readable auto-generated master codes (P00001, S00001, C00001) when the user leaves the code blank.
CREATE SEQUENCE IF NOT EXISTS "product_code_seq" START 1;
CREATE SEQUENCE IF NOT EXISTS "supplier_code_seq" START 1;
CREATE SEQUENCE IF NOT EXISTS "customer_code_seq" START 1;

-- At most one pending approval request per document and approval type.
CREATE UNIQUE INDEX "approval_one_pending" ON "approval_requests" ("type", "entity", "entityId") WHERE "status" = 'PENDING';

-- Inventory quantities and adjustment lines must be meaningful.
ALTER TABLE "stock_adjustment_items" ADD CONSTRAINT "sai_qty_nonzero" CHECK ("qty" <> 0);
ALTER TABLE "stock_adjustment_items" ADD CONSTRAINT "sai_cost_nonneg" CHECK ("unitCost" IS NULL OR "unitCost" >= 0);
ALTER TABLE "purchase_returns" ADD CONSTRAINT "pr_total_nonneg" CHECK ("total" >= 0);

-- A stock movement's value carries the sign of its quantity (inbound ≥ 0, outbound ≤ 0).
ALTER TABLE "stock_movements" ADD CONSTRAINT "sm_value_sign" CHECK (("qty" > 0 AND "totalCost" >= 0) OR ("qty" < 0 AND "totalCost" <= 0));

-- One live (draft or posted) purchase per supplier invoice number; a reversed purchase can be re-entered.
CREATE UNIQUE INDEX "purchase_supplier_invoice_live" ON "purchases" ("supplierId", "supplierInvoiceNo")
  WHERE "supplierInvoiceNo" IS NOT NULL AND "status" <> 'REVERSED';
