-- =============================================================================
-- OD-31 (docs/PHASE5_STEP8_PLAN.md §14, §15): indexes for looking up the lines of a document.
-- Only adds indexes: no table, column, row, rule or trigger changes. Writing to these tables waits while an index
-- is built (well under a second for tens of thousands of rows).
-- =============================================================================

CREATE INDEX "sale_items_saleId_idx" ON "sale_items"("saleId");
CREATE INDEX "purchase_items_purchaseId_idx" ON "purchase_items"("purchaseId");
CREATE INDEX "sales_payment_allocations_saleId_idx" ON "sales_payment_allocations"("saleId");
CREATE INDEX "sales_returns_saleId_idx" ON "sales_returns"("saleId");
CREATE INDEX "sales_return_items_returnId_idx" ON "sales_return_items"("returnId");
CREATE INDEX "stock_movements_journalEntryId_idx" ON "stock_movements"("journalEntryId");
