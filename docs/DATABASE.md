# DMS — Database Design

> Deliverables 3 (ERD & relationships) and 4 (schema). The full, validated schema is
> [`prisma/schema.prisma`](../prisma/schema.prisma) (validated with Prisma 7.10.1 — 63 tables; migrations in `prisma/migrations`).

## 1. Data-type conventions

| Kind | PostgreSQL type | Why |
|---|---|---|
| Money (BDT) | `NUMERIC(18,2)` | exact; up to ৳ 9,999,999,999,999,999.99 |
| Unit cost / purchase rate | `NUMERIC(18,4)` | weighted average needs sub-paisa precision; rounded to 2 dp only when it becomes a journal amount |
| Quantity | `NUMERIC(18,3)` | kg / litre units; `units.allowDecimal` blocks fractions for pcs |
| VAT / commission rate | `NUMERIC(5,2)` / `NUMERIC(18,4)` | |
| Business dates | `DATE` | invoice date has no time-zone ambiguity; "today" computed in Asia/Dhaka |
| Audit timestamps | `TIMESTAMP(3)` stored UTC | displayed Asia/Dhaka |
| IDs | cuid text PK | human numbers (`INV-2627-000123`) are separate unique columns |

## 2. ERD (core financial & stock relationships)

```mermaid
erDiagram
  ROLES ||--o{ USERS : has
  ROLES ||--o{ ROLE_PERMISSIONS : grants
  PERMISSIONS ||--o{ ROLE_PERMISSIONS : in
  USERS ||--o{ SESSIONS : opens
  USERS ||--o| EMPLOYEES : "is"
  EMPLOYEES ||--o| SALES_REPRESENTATIVES : "acts as"

  PRODUCT_CATEGORIES ||--o{ PRODUCT_CATEGORIES : subcategory
  PRODUCT_CATEGORIES ||--o{ PRODUCTS : classifies
  BRANDS ||--o{ PRODUCTS : brands
  UNITS ||--o{ PRODUCTS : measures

  WAREHOUSES ||--o{ INVENTORY : holds
  PRODUCTS ||--o{ INVENTORY : "stock state"
  PRODUCTS ||--o{ STOCK_MOVEMENTS : ledger
  WAREHOUSES ||--o{ STOCK_MOVEMENTS : at

  SUPPLIERS ||--o{ PURCHASES : supplies
  PURCHASES ||--|{ PURCHASE_ITEMS : contains
  PURCHASES ||--o{ PURCHASE_COSTS : "landed costs"
  PURCHASES ||--o{ PURCHASE_RETURNS : returned
  SUPPLIERS ||--o{ PURCHASE_PAYMENTS : paid
  PURCHASE_PAYMENTS ||--o{ PURCHASE_PAYMENT_ALLOCATIONS : settles
  PURCHASES ||--o{ PURCHASE_PAYMENT_ALLOCATIONS : "settled by"

  CUSTOMERS ||--o{ SALES_ORDERS : orders
  SALES_ORDERS ||--o{ SALES : "invoiced as"
  CUSTOMERS ||--o{ SALES : buys
  SALES ||--|{ SALE_ITEMS : contains
  SALES ||--o{ SALES_RETURNS : returned
  CUSTOMERS ||--o{ SALES_PAYMENTS : pays
  SALES_PAYMENTS ||--o{ SALES_PAYMENT_ALLOCATIONS : settles
  SALES ||--o{ SALES_PAYMENT_ALLOCATIONS : "settled by"
  CUSTOMERS ||--o{ CUSTOMER_PRODUCT_PRICES : "special price"

  CHART_OF_ACCOUNTS ||--o{ CHART_OF_ACCOUNTS : parent
  CHART_OF_ACCOUNTS ||--o| ACCOUNTS : "backs (cash/bank/bKash)"
  JOURNAL_ENTRIES ||--|{ JOURNAL_ENTRY_LINES : "balanced lines"
  CHART_OF_ACCOUNTS ||--o{ JOURNAL_ENTRY_LINES : posted
  CUSTOMERS ||--o{ JOURNAL_ENTRY_LINES : "AR sub-ledger"
  SUPPLIERS ||--o{ JOURNAL_ENTRY_LINES : "AP sub-ledger"
  SALES_REPRESENTATIVES ||--o{ JOURNAL_ENTRY_LINES : "rep sub-ledger"
  JOURNAL_ENTRIES ||--o{ STOCK_MOVEMENTS : "values"

  SALES |o--|| JOURNAL_ENTRIES : posts
  PURCHASES |o--|| JOURNAL_ENTRIES : posts
  SALES_PAYMENTS ||--|| JOURNAL_ENTRIES : posts
  PURCHASE_PAYMENTS ||--|| JOURNAL_ENTRIES : posts
  EXPENSES ||--|| JOURNAL_ENTRIES : posts
  INCOMES ||--|| JOURNAL_ENTRIES : posts
  TRANSACTIONS ||--|| JOURNAL_ENTRIES : "voucher posts"
  JOURNAL_ENTRIES |o--o| JOURNAL_ENTRIES : "reversal of"

  SALES_REPRESENTATIVES ||--o{ REP_CUSTOMER_ASSIGNMENTS : covers
  CUSTOMERS ||--o{ REP_CUSTOMER_ASSIGNMENTS : "assigned to"
  SALES_REPRESENTATIVES ||--o{ SALES : sells
  SALES_REPRESENTATIVES ||--o{ SALES_PAYMENTS : collects
  SALES_REPRESENTATIVES ||--o{ SALES_TARGETS : targeted
  SALES_REPRESENTATIVES ||--o{ COMMISSIONS : earns
```

## 3. Table inventory (mapped to the requested list)

| Requested | Table(s) | Notes |
|---|---|---|
| users, roles, permissions | `users`, `roles`, `permissions`, `role_permissions`, `sessions`, `login_history` | one role per user (simple, auditable) |
| products, product_categories, brands, units | same names + `customer_product_prices` | categories self-reference for sub-categories |
| warehouses, inventory, stock_movements | same + `stock_adjustments(_items)`, `stock_counts(_items)` | `warehouse_id` on every stock row → multi-warehouse later needs no redesign |
| suppliers, customers | same | customer `type` WHOLESALE/RETAIL/BOTH, `default_tier`, `credit_limit` |
| purchases, purchase_items, purchase_payments, purchase_returns | same + `purchase_costs`, `purchase_payment_allocations`, `purchase_return_items` | |
| sales, sale_items, sales_payments, sales_returns | same + `sales_orders(_items)`, `sales_payment_allocations`, `sales_return_items` | |
| accounts, chart_of_accounts | `accounts` = money accounts (Cash/Bank/bKash/Nagad) each linked 1:1 to a COA leaf | |
| journal_entries, journal_entry_lines | same | the single source of financial truth |
| transactions | `transactions` = manual vouchers (Receipt/Payment/Contra/Journal) | |
| expenses, incomes | same + `expense_categories`, `income_categories` (each → COA account), `attachments` | |
| employees, sales_representatives, commissions | same + `rep_customer_assignments`, `sales_targets`, `commission_rules` | |
| notifications, sms_logs | same (`sms_logs` holds SMS **and** email history, column `channel`) + `message_templates` | |
| audit_logs, system_settings | same + `company`, `financial_years`, `document_sequences`, `idempotency_keys` | |

## 4. Default Chart of Accounts (seeded; `system_key` accounts are protected)

```
1000 ASSETS
  1100 Current Assets
    1110 Cash in Hand                [CASH]            ← accounts: "Cash"
    1120 Bank Accounts (group)       → 1121 <bank>…    ← accounts: one per bank a/c
    1130 Mobile Banking (group)      → 1131 bKash, 1132 Nagad
    1200 Accounts Receivable         [AR]              control a/c, sub-ledger by customer_id
    1250 SR/DSR Receivable           [SR_RECEIVABLE]   cash collected but not deposited, by sales_rep_id
    1300 Inventory                   [INVENTORY]
    1400 VAT Input (Purchase VAT)    [VAT_INPUT]       seeded inactive (not VAT-registered)
    1500 Advances & Prepayments
  1600 Fixed Assets
2000 LIABILITIES
  2100 Accounts Payable              [AP]              control a/c, sub-ledger by supplier_id
  2200 VAT Payable (Output)          [VAT_OUTPUT]      seeded inactive
  2300 Commission Payable            [COMMISSION_PAYABLE]
  2400 Salaries Payable
  2500 Loans
  (customer advances are NOT a separate account: an overpayment is a credit balance on AR — decision 4)
3000 EQUITY
  3100 Owner's Capital               [CAPITAL]
  3200 Drawings
  3300 Retained Earnings             [RETAINED_EARNINGS]
  3900 Opening Balance Equity        [OPENING_EQUITY]
4000 INCOME
  4100 Sales – Wholesale             [SALES_WHOLESALE]
  4200 Sales – Retail                [SALES_RETAIL]
  4300 Sales Returns (contra)        [SALES_RETURNS]
  4400 Sales Discount (contra)       [SALES_DISCOUNT]
  4500 Delivery Charge Income        [DELIVERY_INCOME]
  4900 Other Income
5000 COST OF SALES
  5100 Cost of Goods Sold            [COGS]
  5200 Inventory Adjustment / Shrinkage [STOCK_LOSS]
  5300 Damaged Stock Write-off       [STOCK_DAMAGE]
6000 OPERATING EXPENSES
  6100 Salaries · 6200 Rent · 6300 Electricity · 6400 Transportation · 6500 Delivery
  6600 Maintenance · 6700 Office · 6800 Commission Expense [COMMISSION_EXPENSE] · 6900 Other
```
("Purchase" in the requirement list is not a P&L account under perpetual inventory — purchases go to **Inventory**; purchase reports come from `purchases`.)

## 5. How financial transactions, journals, ledgers and stock relate

```
 Business document (sale, purchase, payment, expense, voucher, adjustment)
        │ 1 : 1 (posted)                         │ 1 : N
        ▼                                        ▼
 journal_entries ── 1 : N ──► journal_entry_lines    stock_movements ──► inventory (qty, avgCost)
   (Dr = Cr)                    account_id + optional         (signed qty, unit cost,
                                customer_id / supplier_id /    total cost, journal_entry_id)
                                sales_rep_id / employee_id
```

- **General ledger** of any account = `SUM(debit) − SUM(credit)` over `journal_entry_lines` for that `account_id` (sign flipped for credit-normal accounts).
- **Customer ledger / due** = lines on the **AR** account where `customer_id = X`. **Supplier ledger / payable** = lines on **AP** where `supplier_id = X`. **SR/DSR balance** = lines with `sales_rep_id = X` (SR receivable, commission payable). There is no editable "balance" column anywhere.
- **Control-account reconciliation:** `Σ customer balances = AR GL balance`, `Σ supplier balances = AP GL balance`, `Σ stock_movements.total_cost = Inventory GL balance = Σ inventory.qty × avg_cost (± rounding)`. A `verify-ledgers` script and an admin "Integrity check" screen run these.
- **Document ↔ allocation:** payments are linked to invoices through `*_payment_allocations` (for "invoice paid / partial / due" status and ageing), but the customer's *balance* always comes from the ledger, so unallocated payments and advances are still correct.
- **Opening balances** are posted as `OPENING_BALANCE` journal entries against *Opening Balance Equity* (and `OPENING` stock movements for opening stock); the `opening_balance` fields on parties are informational only.

## 6. Database-level integrity (hand-written SQL migration)

```sql
-- one side only, non-negative
ALTER TABLE journal_entry_lines ADD CONSTRAINT jel_one_side
  CHECK (debit >= 0 AND credit >= 0 AND (debit = 0) <> (credit = 0));

-- entry must balance (deferred so lines can be inserted one by one inside the tx)
CREATE CONSTRAINT TRIGGER je_balanced AFTER INSERT OR UPDATE ON journal_entry_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION assert_journal_balanced();

-- ledgers are append-only
CREATE TRIGGER jel_immutable BEFORE UPDATE OR DELETE ON journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION raise_immutable();
CREATE TRIGGER sm_immutable  BEFORE UPDATE OR DELETE ON stock_movements ...;
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON audit_logs ...;
-- journal_entries: only status POSTED→REVERSED may change

-- one live posting per source document
CREATE UNIQUE INDEX je_one_live_posting ON journal_entries(source, source_id)
  WHERE source_id IS NOT NULL AND reversal_of_id IS NULL AND status = 'POSTED';

-- no posting into group accounts / closed financial years (trigger)
-- inventory: qty_on_hand >= 0 unless setting allow_negative_stock (checked in engine; CHECK when policy = never)
-- positive quantities/amounts on document lines; sale/purchase totals >= 0
```

## 7. Design issues identified and how the schema handles them

| Issue | Resolution |
|---|---|
| Storing balances invites drift | Balances derived from journal lines; indexes `(account_id,date)`, `(customer_id,date)`, `(supplier_id,date)` keep it fast. If volume grows, add a *trigger-maintained* `account_balances` snapshot that users can't edit. |
| WAC needs running state | `inventory` row per product/warehouse, written only by the engine, locked `FOR UPDATE`, reconciled against `stock_movements` (`qty_after`, `avg_cost_after` stored on every movement for audit). |
| Back-dated transactions break WAC | Policy (recommended): stock documents may only be posted **on or after the latest stock movement date of that product**; back-dating needs Admin approval and triggers a cost re-computation job. Approved as decision 7. **Amended 15-12-2026:** back-dated stock documents are refused outright (Option A, see docs/BACKDATED_COSTING.md); no re-computation job. |
| Concurrency (two cashiers sell last unit) | Row locks on inventory in a consistent order (sorted product id) to avoid deadlocks; retry on serialization failure. |
| Duplicate payments | `Idempotency-Key` + `idempotency_keys` table; supplier-invoice-no unique per supplier; UI disables double submit. |
| Document numbering gaps / races | `document_sequences` per doc type per FY locked `FOR UPDATE`; number assigned **at posting**, drafts use cuid. |
| Hard deletes of history | `onDelete: Cascade` only on draft line items; FKs from ledgers are `RESTRICT`; posted documents can only be reversed. |
| Multi-warehouse later | `warehouse_id` everywhere stock lives; `TRANSFER_IN/OUT` movement types and `WarehouseKind.VAN` reserved. |
| Rounding | Line amounts rounded half-up to 2 dp; invoice `round_off` field; COGS per line = round(qty × unitCost, 2); any rounding residue on inventory goes to a rounding line so Dr = Cr exactly. |

## 8. Changes made for the approved decisions (Phase 1)

| Change | Reason |
|---|---|
| `PermissionAction.POST` | posting rights configurable per role, separate from `CREATE` (decision 8) |
| `DocStatus.REVERSED`, `JournalStatus` POSTED → REVERSED only | corrections by reversal; the trigger allows no other update |
| `sales.deliveryStatus / deliveredAt / deliveredById` | warehouse-delivery model (decision 1) |
| `sales.paidAtSale` | cash / credit / due classification (decision 6) |
| `commissions`: `basis`, `period`, `collectedAmount`, `returnsAmount`, `baseAmount`, `rate`, `amount`; unique `(repId, period, basis)` | net-collected-sales commission (decision 10); one accrual per rep per period |
| `approval_requests` (`ApprovalType`, `ApprovalStatus`) | back-dated stock, credit overrides, reversals — maker ≠ checker by CHECK constraint |
| `import_jobs` (`ImportType`, `ImportStatus`) | Excel/CSV import with preview & error report (decision 13) |
| `rate_limits` | login rate limiting stored in PostgreSQL (works across processes, no Redis needed) |
| `sessions.csrfToken` | double-submit CSRF token bound to the session |
| One live posting per document | partial UNIQUE index `je_one_live_posting` on `journal_entries(source, sourceId) WHERE sourceId IS NOT NULL AND reversalOfId IS NULL AND status = 'POSTED'` (a Prisma `@@unique` cannot express it: NULLs are distinct) |

### Integrity checks you can run
`npm run db:verify` (`scripts/verify-ledgers.ts`) re-derives, in one read-only snapshot: every entry balances and matches its header;
trial balance; no postings to group accounts; control-account lines name their party; every REVERSED entry has its reversal;
inventory qty = Σ stock movements; Inventory GL = Σ movement value; Σ qty × avg cost within rounding. Exit code 1 on any failure.

## 9. Phase 2 changes (migration `20261216000000_phase2_inventory_purchases`)
| Change | Why |
|---|---|
| `purchase_items.netValue`, `purchase_items.landedValue` | Returns are valued from the exact amounts the purchase posted (supplier credit = net, stock out = landed), so a full return clears a line to the paisa |
| `purchase_costs.paidFromAccountId` (FK → money_accounts) | An extra cost is either billed by the supplier (added to AP) or paid directly from cash / bank |
| `purchase_supplier_invoice_live`: partial unique (supplierId, supplierInvoiceNo) where not REVERSED | Blocks double entry of a supplier bill, but allows re-entry after a reversal |
| `approval_one_pending`: partial unique (type, entity, entityId) where PENDING | One open request per document, even under concurrent clicks |
| `sm_value_sign` CHECK | A stock movement's value has the same sign as its quantity |
| `sai_qty_nonzero`, `sai_cost_nonneg`, `pr_total_nonneg` CHECKs | No zero-quantity adjustment lines, negative costs or negative return totals |
| Sequences `product_code_seq`, `supplier_code_seq`, `customer_code_seq` | Concurrency-safe automatic codes (P00001, S00001, C00001) |

### Phase 2 final review (migrations `20261217000000_purchase_cost_allocation_basis`, `20261217000100_inventory_control_account`)
| Change | Why |
|---|---|
| Enum `CostAllocationBasis` (BY_VALUE, BY_QUANTITY); column `purchases.costAllocation` | Set when a purchase is posted, so its landed values stay explainable after the setting changes. NULL on drafts and on purchases posted before the column existed (not back-filled: the basis would be a guess) |
| Constraint triggers `jel_inventory_matches_stock` (journal lines) and `sm_inventory_matches_gl` (stock movements), function `dms_assert_inventory_matches_stock()` | At commit, an entry's Inventory lines must equal its linked stock movements. A journal can never move Inventory without stock, or the reverse |

### Phase 2 approval items (migration `20261217000200_money_account_opening_import`)
| Change | Why |
|---|---|
| `ImportType` + `MONEY_ACCOUNT_OPENING_BALANCES` | Cash & bank opening balances import |
| `ApprovalType` + `OPENING_BALANCE_IMPORT` | That import posts only after a second person approves it |
| Pending `BACKDATED_STOCK` requests set to `CANCELLED` | Back-dated stock entries are now refused outright (Option A), so such a request can never lead to a posting |

No new tables or columns. New money accounts created by the import get a `chart_of_accounts` leaf under 1120 / 1130. Their balance is never stored.

### Final decisions before merge (migrations `20261217000300_no_negative_stock`, `20261217000400_opening_import_controls`)
| Change | Why |
|---|---|
| CHECK `inventory_qty_not_negative` (`qtyOnHand ≥ 0`), CHECK `stock_movements_qty_after_not_negative` (`qtyAfter ≥ 0`) | Negative stock is impossible for every user and document, even through direct SQL. Added NOT VALID then validated; an older database with negative rows keeps them, with a notice, while new rows are always checked |
| Triggers `customers_opening_balance_guard`, `suppliers_opening_balance_guard` (`dms_guard_party_opening_balance`) | A posted opening balance copy on a party cannot be changed |
| Trigger `import_jobs_committed_guard` (`dms_guard_committed_import`) | A committed import (the record of what was posted) can be neither changed nor deleted |

Stored running state is still only `inventory` (qty + average cost). Supplier balances, dues, payment status inputs and stock value are always computed from journal lines and stock movements.

## 10. Phase 3 changes (migrations `20261218000000_phase3_sales`, `20261218000100_phase3_return_unit_credit`, `20261218000200_phase3_return_refund_limit`)
The sales tables already existed from the first migration. Phase 3 adds six columns, two sequences and the guards below. Nothing is renamed or dropped, and no earlier migration is changed.

| Change | Why |
|---|---|
| `sale_items.invoiceDiscountShare` | Each line's share of the invoice discount: the below-cost rule (Q1, Q8) and return credits (Q4) use the line's true net value |
| `sale_items.rateSetById` (nullable user id, no FK) | Who set a rate that differs from the resolved list or special price (`listRate`), so a changed rate is never anonymous (Q1). The service lets only a user holding `sales:APPROVE` (with `pricing.allowPriceEdit` on) change a rate, records them here and audits `RATE_CHANGE`; at posting it checks again that this user still holds `sales:APPROVE`. CHECK `si_rate_set_by` requires it whenever `rate ≠ listRate`. It is null when the rate equals `listRate` |
| `sales.belowCostApprovalId` | The approved `PRICE_BELOW_COST` request a posting relied on (checked by `db:verify`) |
| `sales_order_items.listRate` | Orders keep the resolved price beside the rate, as invoices do (Q1) |
| `sales_order_items.rateSetById` (nullable user id, no FK) | The same record for order lines (Q1): who set a rate other than `listRate`, required by CHECK `soi_rate_set_by`. An invoice made from the order may keep that rate and its setter; the setter is checked again when the invoice is posted |
| `sales_payments.atSaleId` (unique, FK) | Marks an invoice's payment at sale, reversed only with the invoice; the Walk-in Customer pays only this way (Q6, Q9) |
| Sequences `rep_code_seq`, `employee_code_seq` | Automatic SR/DSR and staff codes (Q2) |
| CHECKs `si_line_total`, `si_share_nonneg`, `si_rate_set_by`, `soi_rate_set_by`, `soi_amounts_nonneg`, `s_amounts_nonneg` | Line arithmetic; a rate other than the list price names who set it (Q1) |
| CHECK `s_round_off_backstop` (`ABS(roundOff) ≤ 10`) | Hard limit behind the configurable round-off (Q5) |
| CHECK `s_credit_override_independent` | A credit override names an approver who is neither the creator nor the poster |
| CHECKs `sr_needs_invoice`, `sri_needs_invoice_line`, `sci_nonneg` | Every return names its invoice and line; counts are never negative |
| CHECK `cust_walkin_cash_only` + trigger `customers_walkin_guard` | Walk-in Customer: credit limit 0, always active, flag cannot change, cannot be deleted (Q6) |
| Triggers `sale_items_draft_only`, `sales_return_items_draft_only` | Lines change only while their document is a draft |
| Triggers `sales_guard`, `sales_check_posting` | Invoices: created as drafts; posted ones only become REVERSED or update delivery / payment status; never deleted. Posting checks the poster, totals, Walk-in full payment, below-cost approval and credit-override approval. Rate setters are enforced by the CHECKs above and re-checked by the service at posting |
| Triggers `sales_payments_guard`, `dms_check_sales_payment` (at commit), `sales_payment_allocations_immutable`, `sales_payment_allocations_check` | Collections only POSTED → REVERSED; Walk-in pays only at sale; allocations immutable, same customer, never above the invoice or the receipt (invoice row locked) |
| Triggers `sales_returns_guard`, `sales_returns_check_posting` | Returns: drafts only until posted, then frozen. Posting needs a posted invoice of the same customer, Walk-in refund only, quantity ≤ sold, and (second migration) cumulative credit of a line ≤ `ROUND(net × returned qty ÷ sold qty, 2)` |

Second migration (`20261218000100`): replaces `dms_check_sales_return_posting()` only. The first version capped the credit of all returns of a line at the whole line's net value, so a partial return could be credited above the net unit price. The new rule is exactly what the service computes, so valid returns are unaffected.

Stored running state is still only `inventory` (qty + average cost) and the derived `sales.paymentStatus` (recomputed from allocations and returns). Customer balances, dues, ageing and credit exposure are always computed from journal lines.

Third migration (`20261218000200`, owner's return refund rule of 16-12-2026): adds two columns to `sales_returns` and replaces two trigger functions (`dms_check_sales_return_posting()`, `dms_check_sales_payment()`); the earlier migrations are not changed.

| Change | Why |
|---|---|
| `sales_returns.refundAmount` | The part of the return's credit paid back through `refundAccountId`. Back-filled as the whole total for returns posted earlier with a refund account |
| `sales_returns.roundOffAmount` | The part of the credit beyond what the invoice charged (only after a negative round-off); it reverses the round-off (Cr Rounding) instead of being paid or credited |
| CHECK `sr_settlement_parts` | Both parts ≥ 0 and within the total; a refund needs a refund account |
| `sales_returns_check_posting` (function replaced) | Every earlier check, plus the split recomputed from posted documents: outstanding = grand total − live collections − earlier account credits; refund = what is left after the outstanding amount, capped at collected − already refunded (0 without a refund account); round-off part = credit beyond grand total − earlier customer credits. The Walk-in Customer's account credit must be 0 (Q9) |
| `sales_payments_check` (function replaced) | Every earlier check, plus: a collection cannot be reversed while refunds on one of its invoices would exceed what is still collected on it |

The account-credited part of a return is `total − refundAmount − roundOffAmount`; dues and payment status subtract only that part.

`db:verify` now runs 17 checks (9 new for Phase 3); see DEVELOPMENT.md.

