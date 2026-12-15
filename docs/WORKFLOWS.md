# DMS — Business Workflows

> Deliverables 5 (accounting), 6 (inventory), 7 (sales & purchase).
> Notation: **Dr** debit, **Cr** credit. `[KEY]` = system account from the Chart of Accounts (DATABASE.md §4).

## 1. Document lifecycle (applies to every financial document)

```
DRAFT ──(edit freely, no ledger effect)──► POST ──► POSTED ──► REVERSE ──► REVERSED
  │                                          │                    │
  └── delete / CANCELLED (never posted)      │                    └─ creates an equal & opposite
                                             │                       journal entry + stock movements,
                                             │                       dated the reversal date
             one DB transaction: validate → lock → stock movements → journal → number → audit
```
- Posted documents are never edited or deleted. To correct: **reverse** and re-enter, or post a **return / adjustment**.
- Reversal requires `APPROVE` permission and a reason; it is blocked if it would make stock negative or if the period is closed.
- Number is assigned at posting from `document_sequences` (gap-free per FY).

## 2. Accounting workflow (Deliverable 5)

### 2.1 Posting engine contract
```ts
postJournal(tx, {
  date, source, sourceId, narration,
  lines: [{ accountKey | accountId, debit?, credit?, customerId?, supplierId?, salesRepId?, employeeId?, memo? }]
})
```
The engine: resolves system keys → accounts; rejects group/inactive accounts; rejects closed FY; rounds each
line to 2 dp; asserts `Σ Dr = Σ Cr > 0`; asserts AR lines carry `customerId`, AP lines carry `supplierId`;
inserts header + lines; the deferred DB trigger re-checks balance at commit.

### 2.2 Standard postings

| Event | Debit | Credit |
|---|---|---|
| **Purchase** (on credit) | Inventory (net goods + capitalised costs) · VAT Input (if claimable) | AP *(supplier)* = invoice total payable to supplier; Cash/Bank for additional costs paid to third parties |
| Purchase paid at time of purchase | AP *(supplier)* | Cash/Bank/bKash *(separate payment record, same tx)* |
| **Supplier payment** | AP *(supplier)* | Money account |
| **Purchase return** | AP *(supplier)* or Money account (refund) | Inventory (at return cost) ; difference vs. current WAC → Inventory Adjustment |
| **Sale** (wholesale or retail) | AR *(customer)* = grand total · Sales Discount (invoice discount, if shown gross) | Sales–Wholesale / Sales–Retail (net of item discounts) · VAT Output · Delivery Charge Income |
|  | COGS = Σ qty × WAC | Inventory |
| Cash paid at sale | Money account | AR *(customer)* *(collection record, same tx — so even cash sales appear in the customer ledger and the cashbook)* |
| **Customer collection** | Money account (or SR Receivable *(rep)* if collected by SR/DSR in the field) | AR *(customer)* |
| SR/DSR deposits field cash | Money account | SR Receivable *(rep)* |
| **Sales return** | Sales Returns · VAT Output (reversed share) | AR *(customer)* or Money account (refund) |
|  | Inventory at original unit cost (or Damaged write-off if not restockable) | COGS |
| **Stock adjustment / damage / count loss** | Stock Loss / Damaged Stock expense | Inventory (at WAC) |
| Stock gain / found | Inventory | Stock Loss (gain reduces the loss account) |
| **Expense** | Expense account (from category) | Money account |
| **Other income** | Money account | Income account (from category) |
| **Commission accrual** | Commission Expense | Commission Payable *(rep)* |
| Commission paid | Commission Payable *(rep)* | Money account |
| **Contra** (cash → bank, bKash → cash) | Destination money account | Source money account |
| **Journal voucher** | any (non-group) | any — must balance; above threshold needs approval |
| **Opening balances** | Asset accounts / AR *(customer)* / Inventory | Liability accounts / AP *(supplier)* / Opening Balance Equity |
| **Year-end close** | Income accounts | Expense accounts; difference → Retained Earnings (a closing entry, FY then locked) |

### 2.3 Financial statements (all computed from `journal_entry_lines`)
- **Trial Balance:** per leaf account, Σ Dr and Σ Cr for the period (+ opening); total Dr must equal total Cr.
- **Profit & Loss:** Income − (COGS + Expenses) for a date range.
- **Balance Sheet:** Assets = Liabilities + Equity + current-year profit, as at a date.
- **Cash Flow:** direct method from money-account lines, classified by the contra account of each entry (operating / investing / financing mapping on COA groups).
- **Daily Cashbook:** opening balance, every receipt and payment line of the selected money account(s) for the day, closing balance.
- **Customer / Supplier statement:** opening, each document (invoice, return, payment) with running balance, closing.

### 2.4 Duplicate-payment protection
1. Client generates an `Idempotency-Key` (UUID) per form submit; server stores it with the created id and returns the original result on retry.
2. A collection larger than the outstanding due is allowed (decision 4): the excess stays as a credit balance on the customer's AR sub-ledger and is adjusted against later invoices. The UI shows the resulting advance before posting.
3. Same customer + same amount + same reference within N minutes → warning requiring confirmation.

## 3. Inventory workflow (Deliverable 6)

### 3.1 Weighted Average Cost (perpetual)
On every stock **in** with cost:
```
newQty     = oldQty + inQty
newAvgCost = (oldQty × oldAvg + inQty × inUnitCost) / newQty      (4 dp, half-up)
```
On every stock **out**: issued at current `avgCost`; average unchanged. If `oldQty ≤ 0` before an in, `newAvg = inUnitCost`.

| Movement | Qty | Unit cost used | Effect on avg |
|---|---|---|---|
| OPENING | + | entered opening cost | recalculated |
| PURCHASE | + | landed unit cost (rate − allocated discount + allocated capitalised costs) | recalculated |
| SALE | − | current avg | none |
| SALES_RETURN | + | **original sale line unit cost** | recalculated |
| PURCHASE_RETURN | − | original purchase landed cost (difference to avg → adjustment line) | none/recalc. |
| ADJUSTMENT_OUT / DAMAGE / COUNT_LOSS | − | current avg | none |
| ADJUSTMENT_IN / COUNT_GAIN | + | entered cost (default current avg) | recalculated |

### 3.2 `applyMovements(tx, …)` steps
1. Sort lines by product id; `SELECT … FROM inventory WHERE (warehouse,product) IN … FOR UPDATE` (creates zero rows if missing).
2. For each out-line: if `qtyOnHand − qty < 0` and negative stock is not allowed (or the user lacks the override permission) → throw `INSUFFICIENT_STOCK` with product + available qty.
3. Compute cost, insert `stock_movements` (with `qty_after`, `avg_cost_after`), update `inventory` (`version + 1`).
4. Return costed lines → used by the caller to build the COGS / Inventory journal lines, so stock value and GL always move in the same transaction.

### 3.3 Adjustments & physical count (authorization + audit)
```
Stock Count (DRAFT): system qty snapshot ──► enter counted qty ──► submit
      ──► approver (≠ counter, needs stock.APPROVE) ──► generates StockAdjustment
      ──► POST: COUNT_GAIN/COUNT_LOSS movements + journal ──► audit log
Damage / manual adjustment: DRAFT ──► approve ──► POST (same engine)
```
Low-stock alerts: `qtyOnHand ≤ minStock` → dashboard widget + notification (deduplicated per product per day).

## 4. Purchase workflow (Deliverable 7a)

```
New Purchase (DRAFT)
  supplier, supplier invoice no (unique per supplier), date
  lines: product, qty, rate, item discount
  invoice discount, additional costs (capitalise ✓ / expense), VAT
  paid now: amount + money account (optional, partial allowed)
        │ POST (purchase.APPROVE or purchase.CREATE per settings)
        ▼
  1. allocate invoice discount + capitalised costs to lines by value → landedUnitCost
  2. stock IN (WAC update)                         ─┐
  3. journal: Dr Inventory / Cr AP (+costs, VAT)     │ one transaction
  4. if paid now → PurchasePayment + journal + allocation
  5. paymentStatus = UNPAID | PARTIAL | PAID        ─┘
  6. update product.purchasePrice (last purchase rate, informational)
        ▼
Later: Supplier Payment (allocate to one or many purchases, FIFO by default)
       Purchase Return (link to purchase lines, qty ≤ purchased − already returned, stock must be available)
```

## 5. Sales workflow (Deliverable 7b)

### 5.1 Price resolution (per line, on product selection or barcode scan)
```
1. customer special price (customer_product_prices, valid on date)   → if exists
2. else tier price:  channel WHOLESALE → product.wholesalePrice
                     channel RETAIL    → product.retailPrice
3. user may edit rate only with sales.EDIT_PRICE (a sub-permission); selling below cost needs APPROVE
```
Channel defaults from the customer (`WHOLESALE` dealer, `RETAIL` retailer, `BOTH` → user chooses).

### 5.2 Invoice calculation (all Decimal, half-up to 2 dp per step)
```
lineGross    = qty × rate
lineNet      = lineGross − itemDiscount
lineVAT      = lineNet × vatRate        (exclusive mode)   | extracted if VAT-inclusive (setting)
subtotal     = Σ lineNet
grandTotal   = subtotal − invoiceDiscount + Σ lineVAT + deliveryCharge ± roundOff
due          = grandTotal − paidNow
```
Invoice discount is apportioned to lines for VAT and return-value purposes.

### 5.3 Flow
```
(optional) Sales Order: DRAFT → CONFIRMED  (no stock / ledger effect; shows pending qty)
      │ "Create invoice" (full or partial delivery)
      ▼
Sales Invoice DRAFT  (wholesale or retail screen; barcode search; walk-in customer for retail cash)
      │ POST
      ▼
 1. credit check: currentDue + (grandTotal − paidNow) ≤ creditLimit
    else block, or allow with credit-override approval (stored on sale)
 2. stock OUT at WAC (negative-stock rule)            ─┐
 3. journal: AR / Sales, VAT, Delivery; COGS / Inv     │ one transaction
 4. paidNow → SalesPayment + journal + allocation      │
 5. order invoicedQty updated; SR attribution          │
 6. (no commission at sale — accrued monthly on net collected sales, decision 10) ─┘
 7. after commit: SMS/email invoice notification, low-stock notification
      ▼
Print: A4 invoice (PDF) · 80 mm thermal receipt
Later: Customer Collection (allocate FIFO or chosen invoices) · Sales Return (≤ sold − returned)
```

### 5.4 Cash / credit / due classification (dashboard "Sales Today")
- **Cash sale:** paid in full at posting. **Credit sale:** nothing paid at posting. **Due sale (partial):** something paid, balance due.
  (Approved — decision 6; stored as `sales.paidAtSale`.)

## 7. Approved-decision notes (15-12-2026)
- **Delivery:** a posted invoice starts `deliveryStatus = PENDING` and moves through `PACKED` → `DISPATCHED` → `DELIVERED` (who/when recorded). Stock leaves at posting, so the ledger and stock never disagree; delivery status is operational only.
- **VAT:** with VAT disabled (default) no VAT lines are calculated or posted; the formulas in §5.2 apply only once an Admin enables VAT.
- **Commission (net collected sales):** for each rep and month, `base = Σ collections allocated to the rep's invoices − Σ sales returns of those invoices` (discounts are already excluded from invoice value); `amount = base × rate`. Accrual: Dr Commission Expense / Cr Commission Payable *(rep)*. One accrual per rep, period and basis.
- **Back-dated stock documents:** a stock document dated before the product's latest movement creates an `approval_request` (`BACKDATED_STOCK`); it posts only after an Admin (≠ requester) approves.
- **Posting:** a user posts a document only with `<module>:POST`; `APPROVE` is for approvals, reversals and overrides.
