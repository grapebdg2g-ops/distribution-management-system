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
| **Purchase return** | AP *(supplier)* or Money account (refund) | Inventory (at the line's landed cost) ; difference between credit and stock value → Stock Loss (Dr) or Other Income (Cr) — as built, see §4 |
| **Sale** (wholesale or retail) | AR *(customer)* = grand total · Sales Discount (invoice discount, if shown gross) | Sales–Wholesale / Sales–Retail (net of item discounts) · VAT Output · Delivery Charge Income |
|  | COGS = Σ qty × WAC | Inventory |
| Cash paid at sale | Money account | AR *(customer)* *(collection record, same tx — so even cash sales appear in the customer ledger and the cashbook)* |
| **Customer collection** | Money account (or SR Receivable *(rep)* if collected by SR/DSR in the field) | AR *(customer)* |
| SR/DSR deposits field cash | Money account | SR Receivable *(rep)* |
| **Sales return** | Sales Returns · VAT Output (reversed share) | AR *(customer)* for the part that clears what is still due on the invoice; only the rest may go to a Money account (refund), never more than was collected on the invoice and not yet refunded (owner's rule, 16-12-2026); credit beyond what the invoice charged (after a negative round-off) → Rounding. **Walk-in Customer (Q9):** always refunded through a money account (cash, bank or mobile banking) under the overdraw policy; never credited to the walk-in AR, so it never holds an advance or credit balance |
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

### 2.5 Cash / bank overdraw control (Phase 2 final review)
Setting `payments.overdrawPolicy` (Settings → Business → Cash & Bank; changing it needs `settings:APPROVE`). Default **BLOCK** (confirmed by the owner 15-12-2026). Money enters the accounts through the approved cash & bank opening-balance import (§8).

| Policy | Effect |
|---|---|
| `BLOCK` (default) | A payment that would take a money account below zero is refused (`INSUFFICIENT_FUNDS`). |
| `APPROVER_OVERRIDE` | Refused, unless the user has `accounting:APPROVE` and gives a reason; the override is audited as `OVERDRAW_OVERRIDE`. |
| `ALLOW` | No check. |

- **Balance tested:** the lowest end-of-day balance from the payment date onward. A back-dated payment cannot push an earlier day negative, and money that arrives later does not cover an earlier payment.
- **What counts as an outflow:**
  - supplier payments;
  - the amount paid when a purchase is posted;
  - purchase costs paid directly from an account.

  The outflows of one document are added up per account.
- **Concurrency:** the money-account rows are locked during the check, so two payments cannot both spend the same money.
- **Who may change it:** only `settings:APPROVE`.

### 2.6 Control accounts: Inventory (Phase 2 final review; required for Phase 4)
Inventory must always equal the stock ledger, so it is posted only by documents that move stock.

1. **Engine allowlist** (`INVENTORY_POSTING_SOURCES`): PURCHASE, PURCHASE_RETURN, STOCK_ADJUSTMENT, OPENING_BALANCE (opening-stock import), SALE, SALES_RETURN and REVERSAL (a reversal mirrors an allowed entry). Any other source is refused, including the Phase 4 journal, receipt, payment and contra vouchers, expenses, incomes, collections, commission and SR settlements.
2. **Database rule at commit** (migration `20261217000100_inventory_control_account`): for every journal entry with Inventory lines or linked stock movements, Σ(Dr − Cr) on Inventory must equal Σ `stock_movements.totalCost` linked to that entry. Otherwise the transaction is rolled back (`DMS_INVENTORY_WITHOUT_STOCK`). This holds even for direct SQL.
3. **Detective check:** `npm run db:verify` still compares the Inventory GL with the stock ledger.

**Required in Phase 4:**
- Account pickers for manual vouchers must not offer Inventory. The engine refuses it anyway.
- A stock write-up or write-down is always a **stock adjustment**, never a journal.
- Inventory opening balances come only from the opening-stock import.
- AR, AP, SR receivable and commission payable already require their party on every line. Phase 4 vouchers must use the same rule, and the AR / AP balances must reconcile with the customer and supplier ledgers.
- Period locking: no posting into a closed month.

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
2. For each out-line: if `qtyOnHand − qty < 0` → throw `INSUFFICIENT_STOCK` with product + available qty. **There is no override** for any user, role or document (owner's decision 15-12-2026: the setting *Allow negative stock* was removed). PostgreSQL CHECK constraints (`inventory.qtyOnHand ≥ 0`, `stock_movements.qtyAfter ≥ 0`) refuse it even for direct SQL.
3. Compute cost, insert `stock_movements` (with `qty_after`, `avg_cost_after`), update `inventory` (`version + 1`).
4. Return costed lines → used by the caller to build the COGS / Inventory journal lines, so stock value and GL always move in the same transaction.

### 3.3 Adjustments (as built in Phase 2)
```
Stock Adjustment (DRAFT): reason (damage, expiry, loss, found, correction, physical count, other), date, lines (add / remove qty; unit cost for added stock)
      ──► Submit ──► approval request (STOCK_ADJUSTMENT) to everyone with approvals:APPROVE
      ──► Approver (≠ maker) approves ──► posted in the same transaction (refused if stock moved after its date meanwhile):
            gains  : ADJUSTMENT_IN / COUNT_GAIN at entered cost   Dr Inventory  / Cr Other Income
            losses : ADJUSTMENT_OUT / COUNT_LOSS at average cost  Dr Stock Loss / Cr Inventory
            damage / expiry : DAMAGE at average cost              Dr Stock Damage / Cr Inventory
      ──► Reject (reason required) ──► stays DRAFT; the maker can edit and resubmit
Editing a submitted draft withdraws its pending request. Posted adjustments are never edited or deleted.
```
Physical count sheets (snapshot → counted qty → variance adjustment) arrive with Phase 3; until then count differences are posted as "Physical count" adjustments.
Low stock (`qty ≤ minStock`) is flagged on the Products and Stock screens; notifications come with Phase 3.

## 4. Purchase workflow (as built in Phase 2)

```
New Purchase (DRAFT, temporary number)
  supplier, supplier invoice no (unique per supplier among live purchases), date
  lines: product, qty, rate, line discount
  invoice discount; extra costs: billed by supplier OR paid from a money account
        │ Post (purchases:POST) ── dated before a later movement of its products? → refused (§3, Option A)
        ▼   one transaction
  1. calcPurchase: invoice discount shared by value → netValue; extra costs shared by value or qty
     (setting) → landedValue; whole paisa by largest remainder: shares add up exactly, none negative,
     a zero-weight (free) line gets no share of a by-value split
  2. gap-free number PUR-<FY>-000001
  3. journal: Dr Inventory (Σ landed) / Cr AP (payable: lines − discount + supplier-billed costs)
              / Cr money account (costs paid directly)
  4. stock IN at landed unit cost (WAC recalculated)
  5. list purchase price ← latest rate (unless a later-dated purchase exists)
  6. optional payment now → Supplier Payment (below)
        ▼
Supplier Payment (purchases:POST): Dr AP / Cr money account; applied to the chosen purchase,
  then oldest dues first; excess = advance (negative supplier balance).
  Same supplier + amount within 10 min → POSSIBLE_DUPLICATE warning (user confirms).
  Reversal (purchases:APPROVE) = reversing entry; dues ignore reversed payments.

Purchase Return (DRAFT → Post): lines from the purchase, qty ≤ purchased − already returned,
  stock must be on hand. credit = share of the line's net value; stock out = share of landed value.
  Shares are rounded on the running total (units returned so far), so partial returns never add up
  to more than the line and the last units take exactly what is left. If the remaining stock value
  could not cover the landed share, stock leaves at average cost instead (engine guard).
  The basis setting (by value / by quantity) is read when the purchase is posted.
  Journal: Dr AP (or Dr refund money account) credit · Cr Inventory stock value
           · difference → Dr Stock Loss (unrecoverable capitalised cost) or Cr Other Income.

Purchase Reversal (purchases:APPROVE): only if no returns, no live payments, and no later stock
  movement of its products; reversing journal + exact stock reversal; status REVERSED.
Payment status UNPAID / PARTIAL / PAID is derived: grandTotal − live payments − credit-type returns.
```

## 5. Sales workflow (Deliverable 7b)

### 5.1 Price resolution (per line, on product selection or barcode scan)
```
1. customer special price (customer_product_prices, valid on date)   → if exists
2. else tier price:  channel WHOLESALE → product.wholesalePrice
                     channel RETAIL    → product.retailPrice
3. rate changes (Q1, 15-12-2026): only a user holding sales:APPROVE may change a line's rate away
   from the resolved price; the line records who set it (rateSetById). Everyone else uses the resolved rate.
4. below cost (Q1/Q8): if a line's NET unit price (rate − item discount share − invoice discount share)
   is below the product's current WAC, posting needs an independent PRICE_BELOW_COST approval
   (decider ≠ requester, creator, poster), for every user including Admin and Super Admin.
```
At posting, prices are resolved again: lines that kept the resolved price take today's price, and the
user is shown the new total before posting; authorised changed rates are kept. The setting
`pricing.allowPriceEdit` can switch rate changes off for everyone; nothing can switch the below-cost
approval off.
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
Invoice discount is apportioned to lines (stored per line as `invoiceDiscountShare`) for VAT, the
below-cost check and return values.

- **Discounts (Q8):** anyone with `sales:CREATE`/`sales:EDIT` may give item and invoice discounts, within
  the `discount.max*Percent` settings. Discounts count in the net unit price, so they can never avoid the
  below-cost approval.
- **Round-off (Q5/Q10):** |roundOff| ≤ `sales.roundOffLimit` (default ৳1.00, range ৳0.00–৳10.00; the
  database refuses more than ৳10). The setting can be changed only by a user whose role is Admin or Super
  Admin and who holds `settings:APPROVE`; the change is audited.
- **Walk-in Customer (Q6):** cash only: credit limit ৳0, the grand total must be paid in full at posting,
  no credit override; the walk-in customer cannot be made a credit customer or deactivated, and takes no
  collections (Q9).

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
- **Back-dated stock documents (Option A, 15-12-2026; replaces Admin approval):** a stock document (purchase, purchase return, adjustment, opening stock, reversal) is **refused** when any of its products has a movement dated **after** the document's date. The rule is checked by the stock engine under the inventory row locks, so no caller can bypass it.
  - Same-day and later dates are allowed, and so are other products. A past date after every movement needs no approval.
  - **Never negative on any date:** since no movement can be inserted before a later one, the quantity after posting is also the quantity on every later date. The normal "not enough stock" check therefore covers every date, and it has no exception (see §3.2).
  - **Refusal:** the user sees which products moved later and on what date, and gets a button to change the document's date to today and post (adjustments: submit). The refusal and its reason are written to the audit log (`REJECT_BACKDATED`), outside the rolled-back posting. A re-dated document records `dateChangedFrom` in its POST audit entry.
  - **Waiting adjustments:** an adjustment that waited for approval while stock moved after its date is refused on approval; the checker rejects it and the maker re-enters it.
  - Details and the measured risk: docs/BACKDATED_COSTING.md.
- **Posting:** a user posts a document only with `<module>:POST`; `APPROVE` is for approvals, reversals and overrides.

## 8. Excel / CSV import (Phase 2)
```
Choose type (+ opening date for opening stock / balances) ──► upload .xlsx or .csv (≤ 5 MB, ≤ 5,000 rows)
  ──► headers matched (case/spacing ignored), missing required columns rejected up front
  ──► every row validated with the same rules as the forms; duplicates detected in-file and against the DB
  ──► preview: valid / duplicate / error per row, notes (e.g. "new brand will be created"), CSV error report
  ──► Import (imports:POST): re-validated inside one transaction; if anything changed → nothing saved
      (all opening imports — stock, customer, supplier, cash & bank balances: Submit for approval
       (imports:POST; re-validated, audited REQUEST_APPROVAL) → a second person with approvals:APPROVE and
       accounting:APPROVE, neither the uploader nor the submitter, approves (audited APPROVE) → re-validated
       and posted in the same transaction (audited IMPORT_COMMIT); reject (reason required, audited REJECT)
       → import cancelled, nothing posted. Master-data imports are imported directly.)
        products / categories / suppliers / customers   → master records (codes generated when blank)
        opening stock         → OPENING movements, Dr Inventory / Cr Opening Balance Equity (products with no history)
        customer balances     → Dr AR (receivable) or Cr AR (advance) / Opening Balance Equity, once per customer
        supplier balances     → Cr AP (payable) or Dr AP (advance) / Opening Balance Equity, once per supplier
        cash & bank balances  → Dr each money account / Cr Opening Balance Equity, one entry, once per account
```

**Opening imports need independent approval** (owner's decisions 15-12-2026): opening stock, customer and supplier opening balances and cash & bank opening balances can never be committed directly.
- **Re-validated twice:** the file is checked again when submitted and again inside the approving transaction. If the books changed meanwhile (a product got stock history, a party or account got an opening balance), nothing posts and the file is uploaded again.
- **Double entry:** every opening import is one journal entry, source OPENING_BALANCE, against Opening Balance Equity. Opening stock also writes OPENING stock movements equal to the Inventory debit (enforced by the Inventory control rule, §2.6).
- **Posted records are frozen.**
  - Journal lines and stock movements are immutable, as before.
  - A committed import job can be neither changed nor deleted (trigger `import_jobs_committed_guard`).
  - A customer's or supplier's posted opening balance cannot change (triggers `customers_` / `suppliers_opening_balance_guard`). Their other details stay editable.
  - Corrections are reversals (Phase 4).

**Cash & bank opening balances** (approved 15-12-2026):
- **Rows:** one row per account, matched by name to an existing account (e.g. *Cash in Hand*), or a new bank / mobile-banking account. A new account needs its type, bank or provider, and account number. It is created on approval with its own ledger account under 1120 *Bank Accounts* or 1130 *Mobile Banking* (codes 112001, 113001, …). New cash accounts wait for account management (Phase 4).
- **Checks:**
  - amount more than 0;
  - one opening balance per account (a reversed one does not count);
  - a name or bank account number repeated in the file or the books is a duplicate;
  - an account that already has transactions before the opening date is refused;
  - type must match for an existing account;
  - inactive accounts are refused.
- **Integrity:**
  - the balance is never stored on the account; it is the sum of its journal lines;
  - posted lines cannot be edited or deleted (immutability triggers);
  - a correction is a reversal;
  - upload, approval request, decision and commit are all audited.

