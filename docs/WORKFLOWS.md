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
| Commission payment reversed *(separate document `CPR-`; the payment never changes; another user than its recorder, above the approval limit by request; OD-36)* | Money account | Commission Payable *(rep)* |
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


## 9. Accounting workflows (Phase 4)
Menu **Accounting**: Chart of Accounts, Money Accounts, Vouchers, Expenses, Income, Expense / Income Categories, Opening Balances, Approvals, Statements. Period lock and year-end close live under **Settings → Financial Years**. Every amount is computed from `journal_entry_lines`; no balance is stored (D14, M1). Every rule below is enforced in the service and, where marked **DB**, again by the database (docs/DATABASE.md §11).

### 9.1 Permissions
| Action | Needs |
|---|---|
| View accounting screens, ledgers | `accounting:VIEW` |
| Create / edit Chart of Accounts, money accounts, categories (D3, D4) | `accounting:EDIT` |
| Create and edit a voucher draft | `accounting:CREATE` |
| Post a voucher; record an expense or income (D5) | `accounting:CREATE` **and** `accounting:POST` |
| Approve a JV, decide a reversal, reverse a document, move the lock forward | `accounting:APPROVE` (never the maker of the request) |
| Ask for or approve a period unlock or a year-end close (D13) | a **system** Admin / Super Admin role, plus `accounting:APPROVE`; asker and approver are two different people (**DB**) |
| Statements | `reports:VIEW` (+ `accounting:VIEW` for the General Ledger and Cashbook); CSV export `reports:EXPORT` (audited) |
| Change the approval limit `posting.journalApprovalThreshold` (C2) | Admin / Super Admin with `settings:APPROVE`; sensitive setting, audited |

No new accounting permission was given to Data Entry Operator or Manager (D6). A custom role can never act as Admin: role codes are fixed and SUPER_ADMIN / ADMIN exist only on system roles (**DB**).

### 9.2 Chart of Accounts and money accounts (D3, D4, C5)
- New accounts: a leaf or group under a group of the same type. Petty cash is its own leaf (e.g. 1115) beside 1110 Cash; 1110 is unchanged.
- System accounts keep everything but their name. An account with postings keeps its code, type, normal balance, parent and group / leaf kind; its name may change (audited). Deactivation only at a zero balance; deletion only of a non-system account never posted to (**DB**).
- Money accounts (cash, bank, bKash, Nagad, petty cash) map 1:1 to a ledger leaf; deactivated only at zero; kind and ledger account never change (**DB**).

### 9.3 Vouchers RV / PV / CV / JV (D1, D9, D10, C1–C3)
| Type | Lines | Rule |
|---|---|---|
| RV Receipt | Dr one money account / Cr other accounts | no AR / AP (D9) |
| PV Payment | Dr other accounts / Cr one money account | no AR / AP (D9); overdraw policy |
| CV Contra | money account → money account | overdraw policy on the source |
| JV Journal | any allowed leaf; balanced | the only voucher that may touch AR (with a customer), AP (with a supplier) or 3900 |

No voucher, expense or income may post to Inventory, SR Receivable, Commission Payable (D10), Retained Earnings 3300, COGS 5100, Rounding or an inactive VAT account (C3); sales revenue, returns and discount accounts are JV-only (**DB**).

Flow: **Draft** (edit or delete freely) → **Post** →
- a JV whose total is **above** the limit (default ৳50,000), or any JV touching 3900, becomes **Pending approval** and is locked for editing; another user with `accounting:APPROVE` approves (it posts in the same transaction) or rejects (back to Draft with the note) (**DB**: `je_approval_required`);
- otherwise it posts at once, numbered RV- / PV- / CV- / JV- per financial year.

A request keeps the limit in force when it was submitted; `db:verify` checks each JV against the limit in force when it was posted.

### 9.4 Expenses and other income (D5, D11)
- Pick a category (mapped to an active expense or income leaf), a money account, date, amount and note; it posts at once: expense Dr category / Cr money account (overdraw policy), income Dr money account / Cr category. Numbers EX- / IN- per financial year. No drafts and no approval.

### 9.5 Reversals (D7, D8)
- Vouchers, expenses, income and opening-balance journals are corrected only by reversal, with a mandatory reason; nothing posted is edited or deleted.
- Amount ≤ the limit: an `accounting:APPROVE` user reverses at once. Above it: a REVERSAL approval request; a different `accounting:APPROVE` user decides and the reversal posts in that transaction (**DB**).
- Date (D8), decided when the reversal posts: the original date while its period is open, otherwise today. A reversal cannot be reversed, and a document is reversed only once. Entries of a closed year cannot be reversed (**DB**).
- Phase 1–3 reversals (sales, purchases, collections, supplier payments, returns) keep their own rules; only the period lock is added.

### 9.6 Opening balances (D12)
- Customers, suppliers, money accounts and stock come in through the approved opening imports (Phase 1–2). Other opening figures (fixed assets, loans, capital, advances) are JVs dated the go-live date against **3900 Opening Balance Equity**, always with second-person approval (C1).
- **Accounting → Opening Balances** lists every opening entry, totals by category, the trial balance at go-live and net assets against 3900. Once verified, move the 3900 balance to Capital with a JV (Dr 3900 / Cr 3100 or the reverse; approval required).
- A wrong customer, supplier or money-account opening is reversed from that screen and imported again; the party's opening figure follows the ledger automatically (**DB**). A wrong opening stock is corrected only by a stock adjustment.

### 9.7 Period lock, unlock and year-end close (D2, D13, D15, C4, C6)
**Lock.** One "locked through" date per financial year. A user with `accounting:APPROVE` moves it **forward** only: inside the year, not after today, and not while any draft or pending approval is dated on or before the new date (the screen lists them; post, reject or re-date them first). Once locked, nothing — sale, purchase, return, collection, payment, adjustment, count, import, voucher, expense, income or any reversal — can be dated on or before the date (**DB**, every path). The error tells the user to use an open date.

**Unlock.** An Admin / Super Admin asks for an earlier date with a reason (PERIOD_UNLOCK); a **different** Admin / Super Admin approves; the new date applies at once, and each approval is used once. Re-locking is a normal lock.

**Year-end close.** Settings → Financial Years → Close shows the checks:
1. the year is open; 2. locked through its last day; 3. the next year exists; 4. earlier years are closed; 5. no draft or pending approval in the year; 6. all 27 ledger integrity checks pass; 7. the trial balance agrees.

A non-zero 3900 balance is a warning only. An Admin / Super Admin asks for the close (YEAR_END_CLOSE) with a reason; a **different** Admin / Super Admin approves; in one transaction the closing entry (dated the last day) moves every income and expense account into 3300 Retained Earnings and 3200 Drawings into 3100 Capital (D15), and the year is marked closed. **A closed year never reopens** and nothing in it can change; mistakes are corrected by a JV in the next year. Keep at least two Admin / Super Admin users, or unlock and close are impossible. Back up before closing.

### 9.8 Statements (D16, D17)
Accounting → Statements: Trial Balance, General Ledger, Profit & Loss (excludes the closing entry, so a closed year still shows its profit), Balance Sheet, Cash Flow (direct; Operating = income, expenses, AR / AP; Investing = fixed assets; Financing = capital, drawings, loans; anything else shown as **Unclassified**, never guessed; contra between money accounts excluded), Cashbook, Cash & Bank Position, Supplier Statement, and the voucher, expense and income registers. Every statement exports to CSV (formula cells neutralised, export audited) and prints from the browser (print to PDF). Date ranges are capped at 5 years.

### 9.9 Dashboard
Cash & bank balances, Expenses Today, Profit & Loss this month and Pending accounting approvals (with "for you" and "yours") are computed from posted journal lines and approval requests only, and only for users allowed to see them; the API (`/api/v1/dashboard`) returns `null` for any section the user may not see. The dashboard only reads.

**SR & DSR — this month** (`sr:VIEW`, Phase 5): field cash not yet deposited (1250), field collections waiting to be posted, commission payable (2300), and achievement of the month's sales and collection targets by the definition of the Targets page, for the SR / DSRs that have a target. An SR self-service login sees its own figures only. **Sales Progress** compares the whole company's sales with the same days last month.

### 9.10 Upgrading, backup and restore
A backup holds the database and the uploaded files together (Phase 6 Step 4); `restore.sh` brings both back. Encryption, the copy away from the server and the rehearsal: docs/DEPLOYMENT.md §6–§9 (Phase 6 Step 6).

Before upgrading: back up (`scripts/backup.sh` or Settings → Backup) with the application stopped; set `DMS_DB_WRITE_KEY` in the server's environment (`openssl rand -hex 32`); then `npm run db:generate`, `npm run db:migrate`, `npm run db:seed` (it also registers the write key), `npm run db:verify` (every check passes), and only then start the application. If a migration fails, do not edit it or mark it applied: run `scripts/restore.sh <backup>` (one transaction, all or nothing; it removes half-applied objects), fix the cause, and deploy again. See docs/DATABASE.md §11.

### 9.11 What the database enforces, and its limits
Posted sales, purchases, returns, collections, supplier payments, stock adjustments, stock counts, vouchers, expenses, income, journal entries, stock movements, approvals and the audit log cannot be changed or deleted with ordinary SQL either: drafts stay editable, and posted documents change only through the application's posting, approval and reversal steps (docs/DATABASE.md §6, §10, §11). This protection is **not tamper-proof** against someone who holds the application's database credentials, because that role owns the tables and can switch triggers off; a separate runtime role comes with deployment hardening in Phase 6. Keep the credentials secret and run `npm run db:verify` regularly.

**Approvals and the audit log.** The database accepts approval requests and audit entries only from the application's own transactions, which carry the secret write key `DMS_DB_WRITE_KEY` (the database keeps only its SHA-256). With plain SQL, without the key, nobody can create a request, approve, reject, cancel, edit or delete one, or add an audit entry. Even with the key the approval rules hold in the database: a request starts **Pending**; only a different, active user with the right permissions for that type approves or rejects it (the same rules as the Approvals screen); what it is about (type, document, reason, amount in its payload, requester) never changes; once decided it never changes again and an approval cannot be moved to another document; requests are never deleted. The decision and audit times are the database server's clock. Limits: someone holding both the server's environment (the key) and the database login can act in any entitled user's name, as the application does after checking the session; and the table owner can still switch triggers off or replace the key with DDL — both are part of the Phase 6 database-role work. The key is sent to PostgreSQL as a query parameter, so production must keep PostgreSQL's parameter logging off or the key could appear in its logs. Content-Security-Policy and HSTS headers are also deferred to Phase 6. None of these limits is solved yet.

## 10. Staff and salary (Phase 5 Step 6, as built)
Plans: docs/PHASE5_STEP6_PLAN.md (owner decisions S1–S15, C1–C7, P1–P7, Q1–Q4) and the sub-step plans 6c–6f (OD-1–OD-16). Database objects: docs/DATABASE.md §12.

### 10.1 Who may do what
| Permission | Granted to (seed) | Allows |
|---|---|---|
| `staff:VIEW` / `CREATE` / `EDIT` / `EXPORT` | Admin, Manager (Accountant: VIEW) | Employee profiles (no salary, no NID); employee list CSV (VIEW + EXPORT) |
| `salary:VIEW` | Admin, Accountant (Super Admin always) | Salary pages, reports, payslips; salary rows in ledgers and the audit log unmasked |
| `salary:CREATE` | same | Structures, sheet generate / edit / recalculate / submit |
| `salary:APPROVE` (+ `approvals:APPROVE`) | same | Approve a sheet (= post), reverse a sheet or payment, decide reversal requests |
| `salary:POST` | same | Record payments, Pay sheet |
| `salary:EXPORT` / `PRINT` | same | Salary report CSV / sheet print |

Custom roles follow the same keys. The SR self-service login never reaches a salary endpoint.

### 10.2 Employee profile
`/staff` → New employee: name, designation, department, mobile, e-mail, address, join date. An employee is never deleted. **Deactivate** asks for the exit date and a reason; an inactive employee without an exit date is refused (P2, also by the database). An SR/DSR's name, mobile, designation and status are edited on the SR/DSR page. A login may be linked to the employee (not by that user themselves); salary rules use this link to recognise a user's own salary.

### 10.3 Monthly salary
1. **Structure** (`/salary/structures`): from a month on, gross salary plus recurring allowances and deductions. Locked once a submitted or posted line uses it; a later month gets a new structure.
2. **Generate** (`/salary` → Generate sheet): one sheet per month, during or after the month. One line per employee eligible by join / exit date with a structure; full gross, no proration. Employees left out are listed (no structure; check dates).
3. **Edit** the draft: one-time allowances / deductions per line (an adjustment may name an earlier posted sheet); net = gross + allowances − deductions, never below 0. **Recalculate** previews and applies structure changes.
4. **Submit for approval**. Refused when stale, incomplete or all zero.
5. **Approve and post** (`/salary/approvals`): another user, not a maker (creator, editors, submitters, recalculators), without an own line, only after the month has ended. Posting: journal SALARY dated the month's last day, Dr 6100 Salaries & Wages / Cr 2410 Salaries Payable (Payroll) per employee. **Reject** (reason) sends the sheet back to draft.

### 10.4 Payments
Per line (**Pay**) or for the whole sheet (**Pay sheet**): never above the line's unpaid net, dated from the month's last day to today, never the recorder's own salary, from an active cash / bank account; the overdraw policy and period lock apply. Journal SALARY_PAYMENT: Dr 2410 (employee) / Cr money account. Paid and unpaid are always derived from payments and reversals, never stored.

### 10.5 Reversals
- **Sheet:** only while no payment is recorded. At or below the approval threshold (`posting.journalApprovalThreshold`) directly by a `salary:APPROVE` holder who did not post it; above it a request decided by another user. A user with a line on the sheet never reverses or approves it.
- **Payment:** at or below the threshold directly, never by the recorder or the paid employee's login; above it a request, which the recorder or the payee may make, decided by an independent user. The line is unpaid again; the sheet stays posted.
- Both post a mirror journal on the original date while its period is open, otherwise today.

### 10.6 Payslip, print and reports
- **Payslip** (`/salary/payslips/[line]`): lines of posted sheets with net > 0; browser print.
- **Sheet print** (`/salary/[id]/print`): needs `salary:PRINT`.
- **Reports** (`/salary/reports`, at most 24 months, CSV audited):
  - Salary payable as at a date, checked against the 2410 balance.
  - Payment history.
  - Employee salary history.
  - Allowances and deductions.
  - 6100 payroll vs non-payroll per month, checked against the ledger.

### 10.7 What other users see
- **General Ledger and Cashbook:** for users without `salary:VIEW`, the salary lines of an account on one date are one row, `Salary — restricted`, with the day's totals and no employee, number or memo. Balances are unchanged.
- **Dashboard:** salary entries are collapsed in the same way.
- **Audit-log viewer:** salary records read `Salary — restricted`; entries are never hidden.
- **Accepted residual risk (Q4):** a date with one salary payment shows that amount, without identity.
- The endpoint-walk test (Step 6f) calls every read endpoint as Manager and Sales Manager to keep this true.

## 11. SMS and e-mail (Phase 5 Step 7, as built)
Plan: docs/PHASE5_STEP7_PLAN.md (P5-Q15 – Q17, OD-18 – OD-24). Database objects: docs/DATABASE.md §12. Running the worker: README, "Messaging worker".

### 11.1 From event to message
1. An event queues a message in the delivery log (`sms_logs`), with the text already filled in from the template. A failure to queue never stops the business document.
2. The worker (`npm run worker`) picks up queued messages every 5 seconds and sends them. A failed send is tried again after 1, 2, 4 and 8 minutes; after five attempts the message is **Failed**. A message queued again by hand waits 16 minutes between attempts.
3. **SMS are log-only:** no provider is approved, so an SMS ends as "Logged only — no SMS provider" and is never sent. **E-mail** is queued only when a mail server is configured on the server.

| Event | To | When | Switch (Settings → Notifications, off by default) |
|---|---|---|---|
| Payment received | Customer | An office collection or a field collection is posted; not a payment at sale, never the Walk-in Customer | Payment confirmation SMS / e-mail |
| Low stock | Active users who can view stock | A sale or approved adjustment takes a product to or below its minimum | Low-stock SMS / e-mail, together with "Notify on low stock" |
| Due reminder | Chosen customers | A user queues a batch (11.2) | — |

A customer can be **opted out** of SMS, e-mail or both on the customer form (`customers:EDIT`).

### 11.2 Due reminders
`/messaging/reminders` (`messaging:CREATE` and `customers:VIEW`; not for SR self-service):
1. Choose area, SR / DSR, days overdue, minimum due and the channels.
2. **Preview** lists each customer as will be queued, or skipped with the reason: opted out, no address, reminded recently, e-mail not configured, template off.
3. **Queue** creates one batch (`MSG-000001`) of at most 500 customers. Balances and reasons are checked again at that moment. The batch page shows each message's state and who was skipped.

### 11.3 Delivery log, retry and templates
- **Delivery log** (`/messaging`, `messaging:VIEW`): recipients are always masked; the text is on the message's own page. The CSV has no text and is audited.
- **Opted out while waiting:** the worker checks again right before sending. The message is then not sent and shows as failed, "the customer has opted out of this channel".
- **Queue again** (`messaging:CREATE`): only for a failed message; five more attempts. Refused if the customer has opted out since, or if it is an e-mail and no mail server is configured.
- **Templates** (`/messaging/templates`, change with `messaging:EDIT`): one per event and channel; only the listed placeholders; changes are audited with the text before and after. A changed template affects messages queued afterwards.

## 12. Reports (Phase 5 Step 8, being built)
Plan: docs/PHASE5_STEP8_PLAN.md (P5-Q11, Q13, OD-25 – OD-30). Built so far (8a – 8c): the catalogue with 32 reports; Excel and PDF for the older registers, statements and salary reports; payslip PDF.

- **`/reports`** lists only what the user may open: `reports:VIEW` and the view permission of the report's module (sales, collections and gross profit: `sales`; field cash: also `sr`; receivables: `customers`; stock: `stock`; purchases: `purchases`; supplier dues: `suppliers`; SR/DSR, commission and targets: `sr`; delivery log: `messaging`). Not for SR self-service accounts.
- **Excel, PDF, CSV** need `reports:EXPORT`; **Print** needs `reports:PRINT`. All show the screen's figures, with company, filters, user and time.
- **Limits:** 24 months; 10,000 rows for Excel and CSV; 2,000 for PDF and print. Above a limit the file is refused, never cut.
- **Every export file is in the audit log** (`EXPORT`): report, format, filters and row count, never the data. This covers the CSV exports of the other menus too.
- **Sales reports:** net sales = after item and invoice discounts, without VAT, delivery charge and round-off. A return counts on its own date. Reversed invoices are left out. Area, category and brand are today's.
- **Collections:** posted receipts by receipt date. The field cash report is the SR/DSR Receivable ledger: held at start + collected − deposited − written off − offset = held at end.
- **Receivables and supplier dues** show any past day as it was: a later payment, return or reversal is not yet counted. The due list in the Customers menu works the same way. SR/DSR and area are the customer's today.
- **Gross profit** = net sales − cost of goods sold + cost of returned goods put back in stock.
- **Slow stock:** in stock and not sold in the last N days (default 90). **Never sold:** in stock with no posted sale. **Reorder list:** active products at or below their minimum.
- **SR/DSR:** balances and statement come from the ledger. Lists of deposits, write-offs and offsets show reversed documents but do not count them. Commission statements show every status unless one is chosen.
- **Older reports:** sales registers (`sales:EXPORT`, gross profit also `reports:EXPORT`), financial statements (`reports:EXPORT`) and salary reports (`salary:EXPORT`) give Excel, PDF and CSV from their own pages, with the same limits and audit.
- **Payslip PDF:** button on the payslip page; `salary:VIEW`, posted sheets only.
