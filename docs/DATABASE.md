# DMS — Database Design

> Deliverables 3 (ERD & relationships) and 4 (schema). The full, validated schema is
> [`prisma/schema.prisma`](../prisma/schema.prisma) (validated with Prisma 7.10.1 — 65 tables; migrations in `prisma/migrations`).

## 1. Data-type conventions

| Kind | PostgreSQL type | Why |
|---|---|---|
| Money (BDT) | `NUMERIC(18,2)` | exact; up to ৳ 9,999,999,999,999,999.99 |
| Unit cost / purchase rate | `NUMERIC(18,4)` | weighted average needs sub-paisa precision; rounded to 2 dp only when it becomes a journal amount |
| Quantity | `NUMERIC(18,3)` | kg / litre units; `units.allowDecimal` blocks fractions for pcs |
| VAT / commission rate | `NUMERIC(5,2)` / `NUMERIC(18,4)` | |
| Business dates | `DATE` | invoice date has no time-zone ambiguity; "today" computed in Asia/Dhaka |
| Audit timestamps | `TIMESTAMP(3)` stored UTC (every connection of the application sets its time zone to UTC, whatever the server uses) | displayed Asia/Dhaka |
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
| expenses, incomes | same + `expense_categories`, `income_categories` (each → COA account); `attachments`: §15 | |
| employees, sales_representatives, commissions | same + `rep_customer_assignments`, `sales_targets`, `commission_rules` | |
| notifications, sms_logs | same (`sms_logs` holds SMS **and** email history, column `channel`; from Phase 5 Step 7 also the outbox) + `message_templates`, `message_batches` | |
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
| Concurrency (two cashiers sell last unit) | Row locks on inventory in a consistent order (sorted product id) to avoid deadlocks; the journal number is the last number taken; `withTx` runs a transaction again when PostgreSQL ended it for a deadlock or serialization failure (built in Phase 5 Step 8d). |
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


## 11. Phase 4 changes (migrations `20261219000000` … `20261219001100`)
Phase 4 (Accounting) adds two tables (`voucher_lines`, `financial_year_unlocks`, so 65 in all), columns on the existing but until then unused `transactions`, `expenses` and `incomes`, and the database rules below. Every migration is forward-only (12 new): none of the 11 earlier migrations is edited, and where a Phase 4 rule needed correcting, a later migration replaces the function (`CREATE OR REPLACE`) instead of editing the earlier file. `npm run db:check-migrations` enforces the order and that applied migrations never change.

| Migration | Contents |
|---|---|
| `…000000_phase4_enums` | Enum `VoucherStatus` (DRAFT, PENDING_APPROVAL, POSTED, REVERSED) and new values `ApprovalType` PERIOD_UNLOCK / YEAR_END_CLOSE and `JournalSource` YEAR_END_CLOSE. PostgreSQL cannot use an enum value in the transaction that adds it, so they are used from the next migration on |
| `…000100_phase4_accounting_docs` | Vouchers (`transactions`: RV/PV/CV/JV) with draft, pending-approval, posted and reversed states; `voucher_lines` (CHECK `vl_one_side`: a line is either a debit or a credit); reversal fields on expenses and incomes. Triggers `voucher_guard`, `voucher_line_guard`, `expense_guard`, `income_guard` (lines change only in drafts; posted documents only become REVERSED; nothing posted is deleted); `expense_category_account` / `income_category_account` (a category maps to an active expense / income leaf); constraint triggers `je_approval_required` (a JV above the approval limit, or any JV touching 3900 Opening Balance Equity, needs an APPROVED request by someone other than its maker — D1, C1, C2) and `jel_accounting_doc_accounts` (vouchers, expenses and incomes never post to SR Receivable, Commission Payable or Inventory; AR/AP only through JVs — D9, D10) |
| `…000200_phase4_coa_controls` | `coa_guard`: system accounts keep everything but their name; an account with postings keeps code, type, normal balance, parent and group/leaf kind; deactivation only at a zero balance; deletion only of a non-system account never posted to; a parent is a group of the same type (D3, C5). `money_account_guard`: a cash / bank / mobile account is deactivated only at zero; its kind and ledger account never change |
| `…000300_phase4_period_lock` | `financial_years.lockedThrough` / `lockedAt` / `lockedById`; `je_check_period_lock` and `sm_check_period_lock` refuse any journal entry or stock movement dated on or before the lock, whatever writes it; `fy_guard` (a closed year never reopens or changes); unique index `je_one_year_end_close`; `role_guard` (role codes are fixed; SUPER_ADMIN / ADMIN exist only as system roles, so a custom role can never pass an Admin check) |
| `…000400_phase4_expense_income_prefix` | Document sequences EXP- / INC- renamed to EX- / IN- (D11), only while they have never issued a number |
| `…000500_phase4_voucher_amount_check` | Corrects `voucher_posting_link` of 000100: a draft may already carry its total; a posted / reversed voucher has a number, a journal entry and a positive amount |
| `…000600_phase4_opening_correction` | Customer / supplier `openingBalance` and `openingBalanceDate` may change only to match the live OPENING_BALANCE ledger lines, so an opening balance is corrected by reversal and re-import, never edited (D12, M6) |
| `…000700_phase4_period_controls` | `financial_year_unlocks` (each approved unlock applied once; rows immutable, `fy_unlocks_immutable`); `dms_fy_blockers()` (drafts and pending approvals dated in a year up to a date — the lock and the close screen read the same function); `dms_user_can()`; `fy_guard` replaced: the lock moves forward only for a holder of `accounting:APPROVE`, inside the year, not after today and over no blocker (C4); it moves back only with an approved PERIOD_UNLOCK for exactly that date, asked and approved by two different system Admins; a year closes only with an approved YEAR_END_CLOSE request, earlier years closed and no blocker (C6); `fy_close_complete` / `je_close_with_year` (the closing entry and the CLOSED status commit together); `approval_period_request_guard`; postings read the year row `FOR SHARE`, so a lock change and a posting never interleave; no new entry and no reversal in a closed year; a year can no longer be inserted already closed; tighter party opening guard |
| `…000800_phase4_verify_timestamps` | `je_stamp_created_at`, `sm_stamp_created_at`: the database stamps journal entries and stock movements with `clock_timestamp()` after the lock check; `fy_stamp_lock_time` stamps `lockedAt` whenever the lock date changes and refuses a `lockedAt`-only change. Prisma filled these from the application server's clock, which made the "nothing recorded into a locked period" check unreliable |
| `…000900_phase4_no_truncate` | Statement trigger `dms_no_truncate` (BEFORE TRUNCATE) on the 23 tables whose rows are already protected: `accounts`, `approval_requests`, `audit_logs`, `chart_of_accounts`, `customers`, `expenses`, `financial_year_unlocks`, `financial_years`, `import_jobs`, `incomes`, `journal_entries`, `journal_entry_lines`, `login_history`, `roles`, `sale_items`, `sales`, `sales_payment_allocations`, `sales_payments`, `sales_return_items`, `sales_returns`, `stock_movements`, `transactions`, `voucher_lines`. Row triggers do not fire on TRUNCATE, so before this a plain-SQL `TRUNCATE` could empty the audit log or the ledger (found by the Step 11 security scan) |
| `…001000_phase4_document_guards` | Database guards for the posted Phase 2 documents (owner's approval of 16-12-2026), which until then only the application protected: `purchases_guard` (created as drafts; a posted purchase changes only POSTED → REVERSED, and only after its journal entry is reversed, plus its derived payment status; never deleted); `purchase_returns_guard`, `stock_adjustments_guard`, `stock_counts_guard` (created as drafts; once posted the row never changes and is never deleted); `stock_adjustments_check_posting` (at commit: a posted adjustment has an APPROVED STOCK_ADJUSTMENT request decided by its approver, who is not the requester; with CHECK `adj_not_self_approved` this is maker-checker in the database); `stock_counts_check_posting` (a count posts with its posted adjustment, or with no variance); `purchase_items_draft_only`, `purchase_costs_draft_only`, `purchase_return_items_draft_only`, `stock_adjustment_items_draft_only`, `stock_count_items_draft_only` (lines change only on drafts); `purchase_payments_guard` (created posted; only POSTED → REVERSED after the journal entry is reversed; never deleted); `purchase_payment_allocations_immutable` and `purchase_payment_allocations_check` (allocations never change; a new one joins a posted payment to a posted purchase of the same supplier); `dms_no_truncate` on all 11 tables. Draft editing, posting, approval and the purchase / payment reversals of the application are unchanged |
| `…001100_phase4_approval_audit_integrity` | Phase 4 final review (owner's approval of 16-12-2026): approval requests and audit entries are written only through the application. **Write key:** the application sets `dms.write_key` (the secret `DMS_DB_WRITE_KEY`) at the start of every transaction; `dms_app_attested()` compares its SHA-256 with `dms_app_key_hash()`, which holds only the hash (registered by `npm run db:seed` / `npm run db:register-write-key`; until then nothing is attested, so these writes are refused). **`approval_requests_integrity`** (BEFORE INSERT / UPDATE / DELETE): no key → refused (`DMS_APPROVAL_INTEGRITY`); a new request is PENDING with no decider, decision time or note, raised by an ACTIVE user, created at the server's time; type, document (entity, entityId), reason, payload, requester and creation time never change (`DMS_IMMUTABLE`); PENDING → APPROVED / REJECTED only with a decider who is not the requester (`approval_not_self`) and who `dms_may_decide()` — the SQL copy of the application's `canDecide`: an ACTIVE user holding `approvals:APPROVE` plus `accounting:APPROVE` for journal vouchers, reversals and opening imports, a system Admin with `accounting:APPROVE` for unlock / close, `sales:APPROVE` for below-cost and credit overrides, `stock:APPROVE` (and not the counter) for an adjustment from a stock count; the decision time is the server's; PENDING → CANCELLED (withdrawn) with no decider; APPROVED → CANCELLED only for a sale that is still a draft (an edited draft voids its approvals); anything else on a decided request is refused, and no request is ever deleted. **`audit_logs_integrity`** (BEFORE INSERT): no key → refused (`DMS_AUDIT_INTEGRITY`); an action and an entity are required; `createdAt` is the server's `clock_timestamp()`. The existing immutability (`audit_immutable`, `dms_no_truncate`) is unchanged. No existing row is changed |

**Stored values.** Phase 4 stores no balance. Account balances, trial balance, profit & loss, balance sheet, cash book, ledgers, party statements and dashboard figures are all computed from `journal_entry_lines`. The only stored running state is still `inventory` (quantity and average cost) and the derived `sales.paymentStatus`; `customers/suppliers.openingBalance` is an informational copy that the database forces to equal the ledger.

**Approval limit.** `dms_approval_threshold()` reads the `posting.journalApprovalThreshold` setting (default ৳50,000; changed only by an Admin, audited as a sensitive setting). `db:verify` checks every posted JV against the limit that was in force when it was posted (from the setting's audit history).

### Database verification (`npm run db:verify`, 27 checks)
Phase 1–2 (8), Phase 3 (9) and Phase 4 (10). The Phase 4 checks:

1. AR control equals the sum of customer balances; AP control equals the sum of supplier balances.
2. Inventory control account equals Σ quantity × weighted average cost (within rounding).
3. Every posted or reversed voucher, expense and income has exactly one matching journal entry (and no VOUCHER / EXPENSE / INCOME journal exists without its document).
4. Nothing dated on or before a lock date was recorded after that lock was set.
5. Closed financial years: income and expense accounts net to zero, Drawings is cleared, the close was approved.
6. Every applied period unlock was approved by two different Admins, once.
7. Receivables and payables are moved only by journal vouchers, never by receipt, payment or contra vouchers.
8. Vouchers, expenses and income never post to SR Receivable, Commission Payable or Inventory.
9. Every journal voucher above the approval limit, or using Opening Balance Equity (3900), has an approved request.
10. Customer and supplier opening-balance figures equal their opening-balance ledger lines.

Each failure names the records it found. The year-end close check runs all 27 checks and refuses to close while any fails.

### Limits of the database protection
The triggers above refuse every ordinary `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE` and `COPY` that would change a posted record, whatever program sends it, and the application's database role cannot switch them off for its session (`session_replication_role` needs a superuser; tested both ways: refused for the normal application role, while CI's superuser test database shows that a superuser can). They are **not tamper-proof**:

- **Closed in Phase 6 Step 1 (OD-42):** the application used to connect as the role that owns the tables. It now has its own role that only reads and writes rows (section 13), so its login can no longer disable a trigger, replace a function or drop a table. The **owner's** login and a PostgreSQL superuser still can: keep `.env.owner` away from the running server.
- Approval requests and audit entries need the application's write key (migration `…001100`). Without it, plain SQL can neither insert an approval request (pending or decided), nor decide, cancel, change or delete one, nor add an audit entry. With it — that is, for anyone who holds **both** the application server's environment (`DMS_DB_WRITE_KEY`) and the database login — the workflow rules still hold (pending first, a second entitled and active person decides, decided requests never change), but such a person can act in the name of any entitled user, as the application itself does after checking the session. The database checks who decides; it cannot check that that user really pressed the button. Keep the key only in the server's environment, never in the repository, and rotate it if it may have leaked (`.env.example`).
- The owner's role can also replace `dms_app_key_hash()` (registering a key of its own); the application's role cannot.
- The key travels to PostgreSQL as a bound parameter, so it does not appear in `pg_stat_activity` or in statement logs; a server configured to log bind parameters (`log_parameter_max_length`, `auto_explain` with parameters) would record it, so do not enable that in production. The web server and the worker at their start, and `db:verify`, warn for each of `log_parameter_max_length` and `log_parameter_max_length_on_error` that is not `0` or cannot be read (P5-Q20). PostgreSQL's own default for the first is `-1`, so **set both once on every production server**, as the PostgreSQL superuser:

  ```sql
  ALTER SYSTEM SET log_parameter_max_length = 0;
  ALTER SYSTEM SET log_parameter_max_length_on_error = 0;
  SELECT pg_reload_conf();
  ```

  `auto_explain` has a setting of its own (`auto_explain.log_parameter_max_length`), which is not checked; set it to `0` too if that module is loaded.
- Which tables are guarded, and why the others are not, is fixed by `tests/integration/phase5-database-protection.test.ts`: a new table must be guarded or listed there.
- Derived values that the application recomputes (for example `purchases.paymentStatus`) may be updated by plain SQL; they are never used as balances, which are always computed from the journal.

So: protect the database credentials, take regular backups, and run `npm run db:verify` regularly.

### Upgrading an existing database
`prisma migrate deploy` applies each migration as its statements run; a migration that fails part-way leaves its earlier statements in place, and Prisma then refuses further migrations (P3018). So, on a production database:

1. `scripts/backup.sh` (or Settings → Backup) immediately before the upgrade, with the application stopped.
2. Set `DMS_DB_WRITE_KEY` in the server's environment (`openssl rand -hex 32`; at least 32 characters). `npx prisma migrate deploy`, then `npm run db:seed` (idempotent: safe to run again; it also registers the write key — or run `npm run db:register-write-key`) and `npm run db:verify` (every check must pass: 27 at the end of Phase 4, 58 at the end of Phase 5). Start the application only after the key is registered: until then the database refuses every approval and audit write, and the application refuses to open a transaction without the key.
3. If a migration fails: do not edit the migration and do not mark it applied. Run `scripts/restore.sh <backup>`: inside one transaction it empties the schema and restores the backup, so the half-applied objects are removed and, if anything goes wrong, the database is left as it was. After restoring, the script applies pending migrations again, runs the seed when the backup is from an older version (Phase 5 Step 10b; it needs `DMS_DB_WRITE_KEY` as in an upgrade, and `SEED_ADMIN_PASSWORD` only when there is no Super Admin yet) and runs `db:verify`. A migration that refuses old data (`DMS_…_MIGRATION`) stops the upgrade after the earlier migrations, so this restore is needed there too; if the cause is still there the same migration fails again and the database is again restorable. Fix the cause (for example a conflicting object created by hand), restore, and deploy again.

The Step 11 upgrade test exercised all of this on a copy of a Phase 3 database (see DEVELOPMENT.md, "Phase 4 test results"); Phase 5 Step 10b did the same from Phase 4 (docs/PHASE5_STEP10_PLAN.md §10).

## 12. Phase 5 changes (migrations `20261220000000` … `20261222000700`)
Plan: docs/PHASE5_PLAN.md. Forward-only; the 23 Phase 1–4 migrations are unchanged (`npm run db:check-migrations`). This section grows with each implementation step.

| Migration | Contents |
|---|---|
| `20261220000000_phase5_enums` | Enum values only (PostgreSQL cannot use a new enum value in the transaction that adds it). `ApprovalType`: `COMMISSION_STATEMENT`, `SR_SHORTAGE_WRITE_OFF`, `COMMISSION_OFFSET`, `SR_DEPOSIT_REVERSAL`, `FIELD_COLLECTION_REVERSAL`, `SALARY_SHEET`. `JournalSource`: `SR_COLLECTION`, `SR_DEPOSIT`, `SR_WRITE_OFF`, `COMMISSION_OFFSET`, `COMMISSION_PAYMENT`, `SALARY`, `SALARY_PAYMENT` (`COMMISSION` exists since Phase 1). |
| `20261220000100_phase5_engine_rules` | Commit-time trigger `jel_rep_accounts` (`dms_check_rep_account_line`): every line on 1250 SR/DSR Receivable or 2300 Commission Payable names the rep, and only the SR/DSR documents post there — 1250: `SR_COLLECTION`, `SR_DEPOSIT`, `SR_WRITE_OFF`, `COMMISSION_OFFSET`; 2300: `COMMISSION`, `COMMISSION_OFFSET`, `COMMISSION_PAYMENT`; a `REVERSAL` only of such an entry. Vouchers, expenses and income stay refused by the Phase 4 rule (D10). `dms_may_decide()` replaced: Phase 4 rules unchanged; commission statements, shortage write-offs, commission offsets and the above-threshold reversal requests of SR deposits and field collections need `sr:APPROVE` **and** `accounting:APPROVE` (B3, C3, D2, E1, F1; O1: no extra rule on the original poster); salary sheets need `salary:APPROVE` (B2). Kept identical to `canDecide` (test `phase5-foundation`). |
| `20261220000200_phase5_sr_management` | Table **`areas`** (name, `nameKey` = lower-cased, trimmed, single-spaced name — CHECK and unique index, status; never deleted). `sales_representatives.areaId`, `customers.areaId` (FK RESTRICT; the database refuses an inactive area on insert or change). `sales_representatives`: trigger `dms_check_rep` — an SR has no supervisor; a DSR's supervisor is an active SR, not itself; an SR with DSRs cannot become a DSR; deactivation refused with assigned customers, active DSRs, or a non-zero 1250 SR Receivable / 2300 Commission Payable balance; never deleted. Table **`customer_rep_assignments`** (customer, rep, started at/by/reason, ended at/by/reason): partial unique index — one open assignment per customer; trigger `dms_guard_customer_rep_assignment` locks the customer row, refuses the Walk-in Customer and inactive reps, allows only the end fields to change on an open row, keeps ended rows immutable, never deletes; CHECK — a start reason, and an end reason with every end. The Phase 3 `rep_customer_assignments` table is left as it was. Function `dms_active_rep(customer)`. `sales` trigger `sales_rep_at_posting`: on DRAFT → POSTED the invoice's rep must equal the customer's active rep (B6); afterwards the Phase 3 immutability rule keeps it. |
| `20261220000300_phase5_field_cash` | `sales_payments.moneyAccountId` nullable (FK RESTRICT); trigger `sales_payments_rep` — every new collection's `collectedByRepId` equals `dms_active_rep(customer)` (customer row locked); deferred `sales_payments_field_check` — a receipt without a money account must belong to a posted field collection, with journal SR_COLLECTION Dr 1250 (entry rep) / Cr AR (customer), and is reversed together with it. Tables **`field_collections`** (PENDING → POSTED / CANCELLED, POSTED → REVERSED; trigger `field_collections_guard`: entry only PENDING by a `field_collections:CREATE` user, rep = active rep, a self-service user only for its own rep; posting by `sr:POST`, never the creator, rep unchanged since entry (D1), only posting fields change; cancel by creator or `sr:POST`; reversal by `sr:APPROVE` + `accounting:APPROVE`, directly up to `dms_approval_threshold()` and never by the poster, else through an approved FIELD_COLLECTION_REVERSAL request; never deleted), **`sr_deposits`** (POSTED by `sr:POST`, deferred journal check SR_DEPOSIT Dr the account / Cr 1250 (rep); only POSTED → REVERSED with the same threshold rule and SR_DEPOSIT_REVERSAL; never deleted), **`sr_write_offs`** and **`commission_offsets`** (PENDING by `sr:POST`; POSTED / REJECTED only as their approval request was decided, by its decider; deferred journal checks SR_WRITE_OFF Dr 6860 / COMMISSION_OFFSET Dr 2300 (rep), Cr 1250 (rep); 2300 per rep never below zero; never deleted). Deferred trigger `jel_sr_receivable_floor`: a 1250 credit line locks the rep and requires its balance ≥ 0. CHECKs on amounts, reasons and status fields. Helpers `dms_rep_of_user`, `dms_sr_accounting_approver`, `dms_rep_balance`. |
| `20261220000400_phase5_sr_adjustment_reversal_enums` | Enum values only: approval types `SR_WRITE_OFF_REVERSAL`, `COMMISSION_OFFSET_REVERSAL` (owner decision R1). |
| `20261220000500_phase5_sr_adjustment_reversals` | Table **`sr_adjustment_reversals`** — the separate compensating reversal of a posted shortage write-off or commission offset (number `SWR-` / `COR-`, date, exactly one of `writeOffId` / `offsetId` (each unique, FK RESTRICT), rep, amount, reason ≥ 5 characters, unique `reversalEntryId`, unique `approvalId`, reverser). Trigger `sr_adjustment_reversals_guard`: the original (row locked) is POSTED, same rep and amount, rep ACTIVE, the entry is the `REVERSAL` of the original's own entry; without an approval: amount ≤ `dms_approval_threshold()`, reverser holds `sr:APPROVE` + `accounting:APPROVE` and is not the original's `decidedById`; with one: `dms_approval_ok` for the matching type and document (requester ≠ decider); never updated or deleted. The original row is untouched (its Step 3 guard is unchanged). `dms_may_decide` re-created with the two new types in the "sr:APPROVE and accounting:APPROVE" group. Deferred trigger **`jes_sr_reversal_linked`** on `journal_entries`: a `REVERSAL` of an `SR_COLLECTION`, `SR_DEPOSIT`, `SR_WRITE_OFF` or `COMMISSION_OFFSET` entry must be recorded by its document (`field_collections` / `sr_deposits` / `sr_adjustment_reversals`). |
| `20261220000600_phase5_commission` | Step 4 (plan M3, §19 G1–G9). **`sales_payment_allocations.allocatedOn`** DATE, nullable (G8): trigger `sales_payment_allocations_date` stamps a new row with its collection's date when none is given and refuses a date before the collection or after today (Asia/Dhaka); existing rows unchanged (NULL = the collection's date). **`commission_rules`** gains `note`, `createdById`, `createdAt`, `updatedAt` and indexes; function `dms_commission_rule(rep, date)` (the rep's own rule, else its type's default); trigger `commission_rules_guard`: never deleted, basis NET_COLLECTED_SALES, exactly one of rep / rep type, rate 0–100, end ≥ start, insert needs `sr:EDIT`, no overlapping period per rep or per type default (advisory lock), a rule used by a statement line only ended once and not before its last used date, a rep's own rule never covers a date a submitted / posted statement of that rep calculated with another rule. Enum `CommissionStatementStatus` (DRAFT, SUBMITTED, POSTED). Table **`commission_statements`** (number `CMS-`, rep, month (first day), periodEnd (last day), status, base, amount, calculated / submitted / decided by and at, approvalId, journalEntryId); unique (rep, month); one non-posted statement per rep. Trigger `commission_statements_guard`: created as DRAFT with `sr:POST` after the month has ended and after the rep's latest statement; DRAFT→SUBMITTED only with a pending COMMISSION_STATEMENT request by the submitter; SUBMITTED→DRAFT only after that request is rejected; SUBMITTED→POSTED only with `dms_approval_ok` (decider ≠ requester, holding `sr:APPROVE` + `accounting:APPROVE`) and a journal exactly when the amount ≠ 0; posted never changes; never deleted. Deferred `commission_statements_check`: base and amount = Σ lines, every line still uses the rule in force, the journal is COMMISSION for the statement, dated periodEnd, Dr 6800 / Cr 2300 (rep) (mirror when negative). Tables **`commission_statement_lines`** (sale, date, priorPeriod, base ≠ 0, rule, rate, amount = round(base × rate ÷ 100, 2); unique per statement, sale and date) and **`commission_statement_events`** (unique `eventKey` — an event is counted by one statement only — kind ALLOCATION / ALLOCATION_REVERSAL / RETURN, sale, date, payment / return, amount); guard `dms_guard_commission_statement_child`: written or removed only while the statement is a draft, never updated, the invoice is the statement rep's posted invoice dated within the period, a line's rule and rate are those in force on its date, an event matches its allocation, collection reversal or posted return. Table **`commission_payments`** (number `CMP-`, date, rep, money account, amount > 0, reference, note, journal); insert needs `sr:POST`; deferred `commission_payments_journal`: journal COMMISSION_PAYMENT, same date, Dr 2300 (rep) / Cr the money account's ledger account, and the rep's 2300 balance not below zero after it. Deferred trigger `jes_commission_not_reversed` on `journal_entries`: a REVERSAL of a statement's or payment's journal is refused (corrections come through the next statement). `dms_no_truncate` on the five new tables. No seed change (document numbers `CMS` / `CMP` from the registry). |
| `20261220000700_phase5_targets` | Step 5 (plan M4; docs/PHASE5_STEP5_PLAN.md T1–T15, U1–U5). Brings the Phase 1 table **`sales_targets`** into use. A pre-check refuses the upgrade (`DMS_TARGET_MIGRATION`) when an existing row is not a whole calendar month or has a negative amount — nothing is altered silently. New columns `note`, `createdById` (FK users; null only for a row from before Phase 5), `createdAt`, `updatedById` (FK users), `updatedAt`. Checks `sales_targets_month_start`, `sales_targets_month_end` (period = one calendar month) and `sales_targets_amounts` (sales and collection target ≥ 0). Trigger `sales_targets_guard` (`dms_guard_sales_target`): never deleted (`DMS_TARGET_IMMUTABLE`); rep, month and creation fields never change; insert only for an ACTIVE rep (`DMS_TARGET_REP_INACTIVE`, rep row share-locked) by a user holding `sr:EDIT`; update only by a user holding `sr:EDIT` (`DMS_TARGET_INVALID`); `createdAt` / `updatedAt` stamped by the database; refused once the rep's commission statement for that month is POSTED (`DMS_TARGET_FROZEN`, function `dms_sales_target_frozen`, which share-locks the statement row so a concurrent approval waits). Deferred constraint trigger `sales_targets_freeze_at_commit` repeats the freeze check at COMMIT (a statement posted while the change was open wins). `dms_no_truncate` on `sales_targets`. No existing object changed; achievement is computed, never stored. |
| `20261220000800_phase5_salary_enums` | Step 6a. `ApprovalType` gains `SALARY_SHEET_REVERSAL` and `SALARY_PAYMENT_REVERSAL` (own migration: a new enum value cannot be used in the transaction that adds it). |
| `20261220000900_phase5_staff_salary` | Step 6a (docs/PHASE5_STEP6_PLAN.md; S1–S15, C1–C7, P1–P7, Q1–Q4). Pre-checks refuse the upgrade (`DMS_SALARY_MIGRATION`) when 6100 or code 2410 is not as expected; the notice reports counts only. 6100 becomes system account `SALARIES_EXPENSE` (code, name, type, parent and balance unchanged). `employees`: `department` (≤ 80), `exitDate` (not before `joinDate`), `createdById`, `updatedById`; trigger `employees_guard` (never deleted; code and creation fields fixed; legacy `nid` / `salary` null on insert and never changed). Salary tables `employee_salary_structures` (+ components), `salary_sheets` (DRAFT → SUBMITTED → POSTED → REVERSED; one live sheet per month), `salary_sheet_editors`, `salary_sheet_lines` (+ components), `salary_payments`, `salary_sheet_reversals`, `salary_payment_reversals`, each with a guard and `dms_no_truncate`; commit checks for line sums, the sheet journal, approval integrity (P4), the maker-checker rules (S7, S10b), month closed before approval (P7), overpayment and paid-sheet reversal; Q2 (no structure for an employee inactive without an exit date). 2410 lines name the employee and come only from salary documents and their reversals (`jel_salary_lines`, `jes_salary_document`; `dms_check_accounting_doc_line` refuses PAYROLL_PAYABLE). `dms_may_decide` adds the two reversal types (`salary:APPROVE`). |
| `20261220001000_phase5_employee_exit_date` | Step 6b (P2, Option A). `employees_guard` (same S13 body) refuses an employee inserted as inactive, or made inactive, without an exit date, and the clearing of an inactive employee's exit date (`DMS_EMPLOYEE_EXIT_DATE_REQUIRED`). Employees already inactive without an exit date are kept unchanged and listed once, by id, in **`employee_p2_legacy_inactive`** (immutable: `employee_p2_legacy_inactive_guard`, `dms_no_truncate`); the notice reports the count only. |
| `20261220001100_phase5_salary_sheet_rules` | Step 6c (OD-1). Additive: `dms_salary_user_on_sheet(user, sheet)` (the user's linked employee has a line on the sheet); trigger `salary_sheet_reversals_own_line` (BEFORE INSERT) refuses a sheet reversal created by such a user, and `approval_requests_salary_sheet_reversal_own_line` (BEFORE UPDATE, PENDING → APPROVED of a `SALARY_SHEET_REVERSAL`) refuses one decided by such a user (`DMS_SALARY_OWN_LINE`). No 6a / 6b object is replaced. `db:verify` reports both in the sheet-reversal and protection checks (merged, not a separate check: `db:verify` stays at 47; tested by writing both cases past the triggers). The Step 6c final audit (21-12-2026) added no migration. |
| `20261221000100_phase5_salary_payment_sheet_lock` | Step 6d (owner approval of 21-12-2026; docs/PHASE5_STEP6D_PLAN.md §13). Additive: function `dms_lock_salary_payment_sheet()` and trigger `salary_payments_a_sheet_lock` (BEFORE INSERT on `salary_payments`; the name sorts before `salary_payments_guard`, so it fires first) take the payment's sheet row `FOR SHARE` and refuse a sheet that is not POSTED (`DMS_SALARY_INVALID`). A whole-sheet reversal takes the same row `FOR UPDATE`, so a payment and a sheet reversal serialize in the database: a payment after a committed reversal is refused, a reversal after a committed payment is refused by P3 (`DMS_SALARY_SHEET_PAID`). Two payments on one sheet still run side by side. No function or trigger of an earlier migration is replaced; no row is changed. `db:verify` reports the trigger when missing or disabled (staff and salary protection check). |
| `20261222000100_phase5_messaging_enums` | Step 7a. New enum **`MessageEvent`** (`LOW_STOCK`, `PAYMENT_RECEIVED`, `DUE_REMINDER`); `MessageStatus` gains `SENDING` (own migration: a new enum value cannot be used in the transaction that adds it). |
| `20261222000200_phase5_messaging` | Step 7a (docs/PHASE5_STEP7_PLAN.md; P5-Q15 – Q17, OD-18 – OD-24). Pre-checks refuse the upgrade (`DMS_MESSAGING_MIGRATION`) if the Phase 1 tables `sms_logs` or `message_templates` hold rows (no code ever wrote them). **`customers.smsOptOut` / `emailOptOut`** (default false). **`message_templates`** gains `event` (= `code`, CHECK) and `updatedById` (FK RESTRICT); six default English templates are inserted, one per event and channel (subject only for e-mail, CHECK); trigger `message_templates_guard` refuses inserts, deletes and changes to event / channel, and takes changes only from an attested transaction that records the editor. **`sms_logs`** becomes the outbox and delivery log: `event`, `dedupKey` (**unique**, starts with the event), `customerId` / `userId` / `batchId` (FK RESTRICT; CHECK: low stock → a user; payment received → a customer; due reminder → a customer and a batch), `attemptLimit` (5), `nextAttemptAt`, `claimedAt`; CHECKs on lengths, the sent / failed / sending states and attempts ≤ limit. Trigger `sms_logs_guard`: no delete; writes only from an attested transaction; a message is inserted `QUEUED` with no attempt; recipient, text, event, key, links and creator never change; status moves only `QUEUED → SENDING` (one attempt more), `SENDING → SENT / QUEUED / FAILED`, `FAILED → QUEUED` (attempts kept, limit + 5; OD-21). New table **`message_batches`** (due-reminder batch: `batchNo` unique, channels, filters, counts, skipped reasons, creator) with `message_batches_guard` (insert only, attested); sequence `message_batch_no_seq` for `MSG-000001` … (not an accounting number, so not tied to a financial year). `dms_no_truncate` on all three tables. `db:verify` 47 → 49: message states and batch counts; guards, no-truncate, the unique key and the six templates in place. |
| `20261222000300_phase5_document_indexes` | OD-31 (docs/PHASE5_STEP8_PLAN.md §15). Only indexes: `sale_items.saleId`, `purchase_items.purchaseId`, `sales_payment_allocations.saleId`, `sales_returns.saleId`, `sales_return_items.returnId`, `stock_movements.journalEntryId` |
| `20261222000400_phase5_no_truncate` | OD-35 (docs/PHASE5_STEP9_PLAN.md §11). Statement trigger `dms_no_truncate` on `field_collections`, `sr_deposits`, `sr_write_offs`, `commission_offsets`, `sr_adjustment_reversals`, `customer_rep_assignments`. No data or rule changes. |
| `20261222000500_phase5_commission_payment_reversal_enum` | Enum value only: approval type `COMMISSION_PAYMENT_REVERSAL` (OD-36). |
| `20261222000600_phase5_commission_payment_reversals` | OD-36, OD-38, OD-39 (docs/PHASE5_STEP10A_PLAN.md). New table **`commission_payment_reversals`** (payment, approval and journal each unique; reason of 5 characters or more; rep and amount are the payment's). Guard: insert only; `sr:APPROVE` and `accounting:APPROVE`; never the payment's recorder; the rep is active; above the threshold an approved request not decided by the recorder. Commit check: the exact mirror journal. `dms_check_commission_not_reversed` replaced: a payment's journal is reversed only through this document, a statement's never. `dms_may_decide` replaced: one type added. No existing row changes. |
| `20261222000700_phase5_salary_editor_guard` | OD-40 (docs/PHASE5_STEP10_PLAN.md §11.3). `salary_sheet_editors_guard` now also covers INSERT: an editor is recorded only with the application's write key (`DMS_APP_ONLY`), as the acting user and on a draft. Plain SQL therefore cannot change a draft's lines either. No data changes. |

**Seed (idempotent, additive):** account **6860 SR/DSR Cash Shortage Write-off** (expense, under 6000, system key `SR_SHORTAGE_WRITE_OFF`, B7); if code 6860 is already used by a Settings-created account the seed stops with a message instead of using it. New permission modules `salary` (VIEW, CREATE, POST, APPROVE, EXPORT, PRINT) and `field_collections` (CREATE). A permission key that did not exist before the run is granted once to the existing system roles whose default matrix holds it — `salary:*` to Admin and Accountant, `field_collections:CREATE` to Admin, Accountant and Sales Representative (Super Admin holds everything) — and no other grant is added or removed; a later edit in Settings → Roles is respected.

**Salary masking (Step 6e; S11, P6, Q4; no migration).** Readers without `salary:VIEW` never receive salary identity or document data; the classification is the 6a function `dms_is_salary_entry(entry_id)` (source `SALARY` / `SALARY_PAYMENT`, or a `REVERSAL` of one), applied in the services (`src/server/modules/salary/masking.ts`) before rows reach a page, the API or a CSV. General Ledger and Cashbook: all salary lines of the account on one date become one row `Salary — restricted` with that date's debit and credit totals (no entry number, document, memo, party or employee); running balances, opening, closing and totals equal the unmasked figures. Dashboard recent transactions: salary entries collapsed per date and source. Audit-logs viewer: for salary entities and `JournalEntry` entries of salary journals, record id and before / after read `Salary — restricted` (OD-13); entries are never hidden. Account totals (trial balance, P&L, balance sheet, cash position, cash flow) are unchanged; cash flow shows salary payments as operating "Salaries paid" (OD-11). **Accepted residual risk (Q4):** when an account and date hold a single salary payment, its aggregated row equals that payment; identity and document data stay hidden. Backups contain the whole database, as for every table (not a report). Step 6f (no migration) added an endpoint-walk test: every `GET` API route, called as Manager, Sales Manager and an accounting-only custom role on salary test data, returns no salary identity or document data.

## 13. Database roles and search path (Phase 6 Step 1, OD-42)

Migration `20261223000000_phase6_function_search_path`; rights: `prisma/seed/app-role.ts`, set by `npm run db:grant`.

| Right of the application's role | Tables |
|---|---|
| SELECT | All |
| INSERT | All except `_prisma_migrations` |
| UPDATE | All except `_prisma_migrations`, `audit_logs`, `journal_entry_lines`, `login_history`, `stock_movements` |
| DELETE | Only the tables the application deletes from (`DELETE_TABLES`; a test compares the list with the source). The guards still refuse it for posted documents |
| TRUNCATE, structure, temporary tables, `setval` | None |

- **Fixed search path.** Every function has `SET search_path = public, pg_temp`. Otherwise PostgreSQL looks among the session's temporary tables first, and a temporary table named like a real one could mislead a guard. **A migration that creates or replaces a function must add this line**; `CREATE OR REPLACE` drops the setting. `db:verify` names any function without it.
- **Backups** are made with the application's role and contain no rights (`--no-privileges`); a restore needs the owner and sets the rights again.
- **`db:verify`** has one check more (59 with Step 1). It belongs to the installation, not to the books, so the year-end close does not run it.
- **Remaining limit:** whoever holds the application's login **and** `DMS_DB_WRITE_KEY` can act as an entitled user, as the application does. The workflow rules and the fixed history still bind them.

## 14. Linked reversals (Phase 6 Step 2, OD-43)

Migration `20261224000000_phase6_linked_reversals`. Rule by document type: docs/PHASE6_PLAN.md §14.

| Object | Purpose |
|---|---|
| `dms_reversal_problem(entry)` | What is wrong with an entry as a reversal; NULL when nothing is |
| `dms_unlinked_reversals()` | Every place where the rule is broken; used by the migration itself and by `db:verify` |
| `jes_reversal_linked` (at commit) | A reversal entry needs its reversed document |
| `jes_reversed_has_reversal` (at commit) | An entry marked reversed needs its reversal entry |
| `purchases_reversed_entry`, `purchase_payments_reversed_entry`, `sales_reversed_entry`, `sales_payments_reversed_entry` (at commit) | A document marked reversed needs its reversed entry |

A new document type whose entry can be reversed must be added to `dms_reversal_problem`; until then its reversals are refused.

**Mirror rule (Step 2a, OD-50).** Migration `20261225000000_phase6_mirror_reversals`: `jes_reversal_mirror` (at commit) refuses any reversal entry whose lines are not the exact opposite of the original's; `dms_is_mirror(reversal, original)` compares them. It applies to every document type, present and future.

## 15. Attachments (Phase 6 Step 4, OD-45, OD-46)

Migration `20261226000000_phase6_attachments`. `attachments` belongs to a document by `entity` (PURCHASE, SUPPLIER_PAYMENT, EXPENSE, INCOME, VOUCHER) and `entityId`; the file itself is in `UPLOAD_DIR` under `storagePath` (`attachments/<32 hex>.<type>`).

| Object | Purpose |
|---|---|
| CHECK constraints | Kind, size 1 – 5,242,880, SHA-256, file name, and a storage path that agrees with the type; `storagePath` is unique; `uploadedBy` is a user |
| `attachments_guard` | No update; writes only by the application; the document must exist; at most 5 per document; removal only while it is a draft. It locks the document, so posting and removing cannot cross |
| `dms_no_truncate` | The table cannot be emptied |
| `purchases_files`, `transactions_files` | A draft purchase or voucher cannot be deleted while files belong to it |

The database cannot see the disk. `db:verify` reads every file and compares its SHA-256.
