# DMS — Phase 3 Plan: Sales, Customers, Orders, Invoices, Returns, Collections

**Status:** revised 15-12-2026 with the owner's ten final decisions, Q1–Q10 (§7).
- The plan's decisions are **approved**.
- **Implementation authorised by the owner on 15-12-2026,** on branch `phase-3`, through a draft pull request. Merging needs the owner's separate approval. Phase 4 is not started.
- **Q10 clarification (owner, 15-12-2026):** `sales.roundOffLimit` may be changed only by users whose role is **Admin or Super Admin** *and* who hold `settings:APPROVE`. A custom role given `settings:APPROVE` may **not** change it; widening this needs the owner's separate approval.

**Base:** `main` at the Phase 2 merge (`babd16f`). When authorised, work goes on a new branch `phase-3`, through a draft pull request, as in Phase 2.

The scope follows the agreed phase list ("3 · Sales, Customers, Orders, Invoices, Returns, Collections"). It also includes the items that Phase 2 deferred to Phase 3:
- stock count sheets;
- low-stock notifications;
- the credit-override approval screen;
- sales refusing to sell more than is in stock.

**Rules that stay unchanged** (nothing in this plan weakens them):
- double-entry accounting with balanced journals;
- perpetual inventory at Weighted Average Cost (WAC);
- **no negative stock under any circumstances**;
- Option A back-dating restrictions;
- independent maker-checker approval;
- audit logs for sensitive actions;
- posted financial records are never edited or deleted directly, and reversals and adjustments follow the approved rules;
- the Inventory GL stays reconciled with stock movements;
- VAT is disabled by default and configurable;
- no floating-point money;
- the migration naming rule;
- the repository stays public, with no real customer data, passwords, API keys or production secrets.

---

## 1. What Phase 3 delivers

### 1.1 Customers (menu: **Retailer**)
- **List:** search by code, name, mobile or area. Filters by type, status and "has due". Export to CSV, PDF and print.
- **Create and edit fields:**
  - code, name and business name;
  - Bangladeshi mobile number (validated);
  - e-mail, address and area/route;
  - type: Wholesale, Retail or Both;
  - default price tier;
  - credit limit (৳0 = cash only).
- **Deactivate, never delete,** once a customer has any transaction.
- **Walk-in Customer (decision Q6):**
  - cash-only, with a fixed credit limit of ৳0;
  - cannot be converted into a credit customer, given a credit limit, or deactivated;
  - **can never hold a balance of any kind** (decision Q9): no due, no advance and no customer credit. Its AR balance is ৳0 after every posting.
  - In practice:
    - every walk-in invoice is paid in full at posting, with no overpayment recorded (change given back is not an advance);
    - no separate collection can be recorded against it;
    - its returns are always refunded through a money account (§1.6).
  - The screen offers none of these options, the service refuses them, and the database refuses them (§3).
- **Opening balance** is shown read-only. It is posted only through the approved opening import, as built in Phase 2.
- **Special prices** per customer and product, with an optional valid-from and valid-to date. Every change is audited.
- **Customer ledger and statement:**
  - built from AR journal lines (never a stored balance), with a running balance;
  - date range in DD-MM-YYYY;
  - output to PDF, CSV and print.
- **Due list and ageing:** buckets of 0–30, 31–60, 61–90 and 90+ days, by invoice date. A credit balance (overpayment, decision 4) shows as an advance.

### 1.2 Minimal SR/DSR list (menu: **SR & DSR**, decision Q2)
- **Fields:** Name, Type (SR or DSR), Mobile Number (Bangladeshi format, required), and Active/Inactive status. A code is assigned automatically.
- **Storage:** each SR/DSR is a sales-representative record linked to a basic staff record that holds the name and mobile. Both tables already exist, so no schema change is needed. The full staff module stays in Phase 5.
- **Create, edit, deactivate and reactivate.** Never deleted once referenced. An inactive SR/DSR cannot be selected on new documents but stays on old ones.
- **Optional reference** to an active SR/DSR on sales orders, sales invoices and customer collections. An invoice created from an order inherits the order's SR/DSR, and it can be changed while the invoice is a draft.
- **Deferred to Phase 5:** commission, targets, SR receivables, field-cash deposits, customer-to-rep assignments, supervisor hierarchy, and the rest of the SR/DSR module. Until then every collection goes directly to a cash, bank or mobile-banking account.

### 1.3 Sales orders (menu: **Order Management**)
- **Status flow:** `DRAFT → CONFIRMED → PARTIALLY_INVOICED → INVOICED` (or `CANCELLED`). Orders do not touch stock or the books.
- **Order screen:** customer, channel, SR/DSR, delivery date and lines. Prices are resolved as in §2.1, and the rate rules of §2.2 apply.
- **No stock reservation (decision Q3).** Stock on hand and the total pending order quantity (ordered − invoiced, over all confirmed orders) are shown for information only.
- **Pending quantity view;** **create invoice from order** in full or in part. The order's invoiced quantity is updated in the invoice's posting transaction.
- **Stock is checked only when the invoice is posted.** The no-negative-stock rule stays absolute, so a confirmed order can still fail to invoice if stock has gone.

### 1.4 Sales invoices (menu: **Sales**)
- **Wholesale and retail entry screens** with product search and barcode scan. Retail cash sales default to the Walk-in Customer.
- **Prices and rates** follow §2.1–§2.2:
  - only users with `sales:APPROVE` can change a rate away from the resolved price (decision Q1);
  - **any user who can create invoices may apply item-level and invoice-level discounts**; no `sales:APPROVE` is needed just to discount (decision Q8);
  - discounts follow the existing invoice maths and apportionment (§2.3), and count towards each line's net unit price;
  - any line whose net unit price (after the rate change and all discounts) is below current WAC needs an independent second person's `PRICE_BELOW_COST` approval, whatever the user's role (§1.7).
- **Round-off** within the configured limit, default ±৳1.00 (decision Q5, §2.3).
- **Draft, then post** (`sales:POST`). Drafts carry a temporary `DRAFT-…` number. The gap-free invoice number (`INV-2627-000001`) is taken at posting, as purchases do.
- **Posting is one transaction:**
  - price, below-cost and credit checks;
  - stock out at WAC, which refuses insufficient stock and back-dating;
  - the journal;
  - payment at sale;
  - the order update (§2).
- It is protected by the existing idempotency mechanism and refuses duplicates.
- **Walk-in Customer:** the full invoice amount must be received at posting (paid now = grand total, exactly), and no credit override is possible (decision Q6). It can never leave a due or an advance on the Walk-in Customer (decision Q9).
- **Delivery status:** `PENDING → PACKED → DISPATCHED → DELIVERED`, recording who and when. It is operational only: stock leaves at posting (decision 1).
- **Printing:**
  - A4 invoice as PDF and print;
  - **80 mm thermal receipt** through browser print CSS, with no printer driver (decision Q7). No 58 mm layout in Phase 3.
- **Correcting a posted invoice:**
  - reversal is allowed only while nothing depends on it: no return, no allocation from a later collection, and still the latest stock movement for its products;
  - the invoice's own payment at sale is reversed with it in the same transaction, and the money goes back out of the account it came into. The overdraw policy applies, so a walk-in invoice never leaves a credit behind;
  - otherwise the correction is a sales return;
  - a reversal needs a reason and `sales:APPROVE`, and is audited;
  - "reverse and copy" opens a pre-filled new draft.

### 1.5 Customer collections
- **Receipt:** customer, date, money account (cash, bank or mobile banking), amount, optional SR/DSR who collected it (§1.2), reference and note.
- **Allocation:** oldest invoices first, or to chosen invoices. An unallocated remainder stays as the customer's credit balance (decision 4). That credit can later be allocated to new invoices; this moves no money and posts no journal.
- **Journal:** Dr money account / Cr AR (customer).
- **Duplicate protection:**
  - the idempotency mechanism;
  - a warning on the same customer, amount, date and reference, which needs confirmation;
  - the database refuses allocating more than an invoice's open amount or a payment's amount.
- **Receipt print. Reversal** with a reason (`sales:APPROVE`), which also releases its allocations.
- **No collections for the Walk-in Customer** (decision Q9). Its invoices are always settled at posting, so a collection could only create an advance.

### 1.6 Sales returns (decision Q4)
- **Every return must reference an existing posted invoice** of the same customer. Returns without an invoice, against a draft, cancelled or reversed invoice, or for products not on the invoice are refused.
- **Validated against the original invoice and all earlier returns:**
  - per invoice line, returned quantity ≤ sold − already returned;
  - the credited price is the net rate actually charged on that line, after item discount and its share of the invoice discount, recomputed from the invoice and not typed in;
  - the original cost is the line's stored unit cost (WAC at the sale).
- **Restocked returns** go back in at the original unit cost (Dr Inventory / Cr COGS). **Damaged returns** do not go into stock (Dr Damaged Stock / Cr COGS).
- **Registered customers** (owner's rule, 16-12-2026, replacing "credited by default, or refunded"):
  - the return first reduces what is still outstanding on the original invoice (Cr AR);
  - a cash, bank or mobile-banking refund is allowed only for the credit left after the outstanding amount is fully adjusted;
  - the refund never exceeds what was actually collected against that invoice (less earlier refunds);
  - an unpaid or partly paid invoice whose return does not exceed its outstanding balance gets no money refund;
  - without a refund account, the rest stays on the customer's account as an advance;
  - credit beyond what the invoice charged (possible only after a negative round-off) reverses that round-off;
  - enforced in the service and recomputed by the database at posting (migration `20261218000200`); a collection that funded a refund cannot be reversed.
- **Walk-in Customer invoices (decision Q9):** the return is **always refunded through a money account**: cash, bank or mobile banking, chosen on the return.
  - The Walk-in Customer's account is never credited, so no advance or credit balance can arise.
  - "Credit to account" is not offered on screen, and the service, the API and the database refuse it (§3).
- **Every refund** obeys the existing money-account controls and the overdraw policy (Block by default). A refund that would overdraw the account is refused, and the user can choose another account.
- **Audit trail:** every return keeps the original invoice reference (invoice and invoice line). Its audit entry records the invoice, the lines, quantities, credited amounts, refund account and user.
- **Back-dating:** Option A applies through the stock engine. A return dated before a later movement of the product is refused and can be re-dated to today.

### 1.7 Credit-limit and below-cost controls
- **Credit check at posting:** current due + (grand total − paid now) ≤ credit limit.
  - When exceeded, posting is refused, or the poster submits a `CREDIT_LIMIT_OVERRIDE` approval.
  - A **different** user with `approvals:APPROVE` + `sales:APPROVE` decides it.
  - The approval is stored on the invoice (`creditOverride`, `creditApprovedById`).
  - Not available for the Walk-in Customer.
- **Selling below cost (decision Q1):** a line whose **net unit price** is below the product's **current WAC** always needs a `PRICE_BELOW_COST` approval.
  - Net unit price means the rate after item discount and the line's share of the invoice discount. A changed rate, an item discount, an invoice discount, or any combination is caught the same way, so **a discount cannot bypass the check** (decision Q8).
  - This applies whoever enters it, including users with `sales:APPROVE`, Admins and Super Admins, and through the API as well as the screen.
  - The approver is a different user from the one who requested it, created the invoice or will post it, and holds `approvals:APPROVE` + `sales:APPROVE`.
  - The request shows each below-cost line's rate, net price, WAC and loss.
- **How the approvals work** (the existing Phase 2 pattern: an approval unlocks the requester's own posting):
  - the draft is locked while an approval is pending;
  - editing an approved draft voids its approvals;
  - at posting every check is re-run under the stock row locks;
  - a below-cost approval stays valid only if each approved line's rate and discounts (and the invoice discount) are unchanged, and the loss per unit at posting is not larger than the loss approved (WAC may have risen); otherwise posting is refused and a new approval is needed;
  - a credit override stays valid only if the exposure at posting is not larger than the approved exposure.

### 1.8 Carried over from Phase 2
- **Stock count sheets** (Stock → Counts):
  - snapshot of the system quantity → enter counted quantity → variance;
  - on approval it generates a "Physical count" stock adjustment through the existing engine (maker ≠ checker, no negative stock, Option A).
- **Low-stock notifications** (in-app) after a sale or adjustment brings a product to or below its minimum stock. SMS and e-mail come in Phase 5.
- **Approvals screen:** shows credit-override and below-cost requests with links to the invoice.

### 1.9 Dashboard and basic registers
- The dashboard's "Sales Today" (cash, credit, due), receivables and sales chart start showing real figures. The queries already read the sales tables.
- **Registers,** each with CSV and PDF export and print, filterable by SR/DSR where relevant:
  - sales register (by date, customer, channel);
  - collections register;
  - sales returns register;
  - customer due list;
  - a simple gross-profit-by-invoice view (sales − COGS).
- The full report suite stays in Phase 5.

---

## 2. Pricing, calculation and posting rules

### 2.1 Price resolution (WORKFLOWS §5.1)
1. The customer's special price valid on the invoice (or order) date.
2. Otherwise the tier price for the channel: wholesale price or retail price.

The resolved price is stored on each line as `listRate`, and the price charged as `rate`.

### 2.2 Rate changes and discounts (decisions Q1, Q8)
- **Without `sales:APPROVE`:** `rate` must equal `listRate`. The rate field is read-only on screen, and the server refuses any other value (`RATE_CHANGE_NOT_ALLOWED`), including through the API.
- **With `sales:APPROVE`:** the rate may be changed. The change (list rate → new rate, user, document) is written to the audit log.
- **Who counts:** each line stores who set its rate (`rateSetById`). The server refuses a changed rate unless that user holds `sales:APPROVE`. So a rate changed by an authorised user may be posted by anyone with `sales:POST`, and a user without the permission cannot post a changed rate under someone else's name.
- **Re-checked at posting:** the price is resolved again for the posting date. If it differs from the draft's `listRate`:
  - a line that kept the resolved price is updated to the new price, and the user sees the new total before posting;
  - a line with an authorised changed rate keeps its rate, and the check is repeated against the new list price.
- **Below WAC:** see §1.7. A rate change never removes the need for below-cost approval.
- **Discounts (decision Q8):**
  - Discounts are not rate changes. **Any user who may create or edit the invoice** (`sales:CREATE` / `sales:EDIT`) may apply an item-level or invoice-level discount; `sales:APPROVE` is not required.
  - Discounts follow the existing rules: a discount ≥ ৳0, an item discount ≤ the line's gross value, an invoice discount ≤ the subtotal. The invoice discount is apportioned to lines by largest remainder (§2.3).
  - Every discount is included in the line's net unit price. If that price is below current WAC, a `PRICE_BELOW_COST` approval by an independent second person is mandatory, for every role and through every route (screen or API).

### 2.3 Invoice maths (WORKFLOWS §5.2; Decimal, half-up to 2 dp at each step)
`lineNet = qty × rate − itemDiscount` · `subtotal = Σ lineNet` · `grandTotal = subtotal − invoiceDiscount + VAT + deliveryCharge ± roundOff` · `due = grandTotal − paidNow`.

- **Invoice discount** is apportioned to lines by largest remainder, as for purchases. This gives each line's net unit price for the below-cost check (§1.7) and for returns (§1.6).
- **Round-off (decision Q5):** |roundOff| ≤ the setting `sales.roundOffLimit`.
  - Default **৳1.00**; configurable range **৳0.00–৳10.00**, entered as a 2-decimal amount. Only an Admin with `settings:APPROVE` may change it, and every change is audited (decision Q10, §4).
  - A larger value is refused at save and again at posting.
  - Round-off posts to the Rounding account.
- **VAT** is **off** (decision 2), so no VAT is calculated or posted. The VAT path is implemented and tested with VAT switched on in tests only.
- **Walk-in Customer:** paid now must equal the grand total exactly, including round-off, so the invoice leaves no due and no advance (decisions Q6, Q9).

### 2.4 Postings (WORKFLOWS §2.2)

| Event | Debit | Credit |
|---|---|---|
| Sale | AR (customer) = grand total; Sales Discount (invoice discount); Rounding (if negative) | Sales–Wholesale / Sales–Retail; Delivery Charge Income; Rounding (if positive) |
| Cost of the sale | COGS = Σ qty × WAC | Inventory |
| Paid at sale | Money account | AR (customer) — so cash sales also appear in the customer ledger and cashbook |
| Collection | Money account | AR (customer) |
| Sales return, registered customer | Sales Returns | AR (customer) up to the invoice's outstanding amount; the rest to a money account (refund, ≤ collected on the invoice) or AR as an advance |
| Sales return, Walk-in Customer | Sales Returns | Money account (refund) only, never AR (decision Q9) |
| Return of stock | Inventory at original unit cost (or Damaged Stock if not restockable) | COGS |

- **Every entry balances,** checked by the posting engine and by the database's deferred balance rule.
- **Inventory** is written only through the stock engine. Phase 2's control-account rules (engine allowlist + database rule) already allow `SALE` and `SALES_RETURN`. A stock count posts as a `STOCK_ADJUSTMENT`, so no new source is needed.
- **No SR Receivable entries in Phase 3:** that account stays for Phase 5. Referencing an SR/DSR on a document adds no journal line.
- **`paidAtSale` and `paymentStatus`** are set at posting (Cash / Credit / Due, decision 6). Payment status then follows allocations; it is derived and never typed in.

### 2.5 Concurrency
The stock engine's ordered row locks already cover sales. Two invoices racing for the last unit: one posts, the other gets "not enough stock". The below-cost check reads WAC under the same lock. This is covered by concurrency tests, as in Phase 2.

---

## 3. Database (one new migration) and audit

**Migration name:** `20261218000000_phase3_sales`. It comes after `20261217000400`, per the migration naming rule, and the CI check enforces it. A second migration, if needed, takes the next timestamp. Existing migrations are not touched.

**The tables already exist** in the schema: sales, sale_items, sales_orders, sales_payments, allocations, sales_returns, stock_counts, customer_product_prices, sales_representatives and employees. The migration adds guards and only these columns:
- `sales.belowCostApprovalId`: the approved `PRICE_BELOW_COST` request the posting relied on;
- `sale_items.rateSetById` and `sales_order_items.rateSetById`: who set a rate that differs from the resolved price (decision Q1);
- a reversal reason on collections, if the existing reversal path does not already hold one.

Nothing is renamed or dropped.

**Constraints and triggers:**
1. **Immutability:**
   - posted sales, their items, payments, allocations and returns cannot be edited or deleted;
   - a posted invoice may only change `POSTED → REVERSED` and its delivery status (with who and when).
2. **CHECK constraints:**
   - quantities > 0;
   - rates, discounts and amounts ≥ 0;
   - allocation amount > 0.
3. **Returns trigger:** for each invoice line, Σ returned quantity ≤ sold quantity. A return must reference a sale that is `POSTED` and belongs to the same customer (decision Q4).
4. **Allocation trigger:** Σ allocations per invoice ≤ its grand total, and Σ allocations per payment ≤ the payment amount.
5. **Walk-in Customer** (decisions Q6, Q9):
   - `isWalkIn` ⇒ `creditLimit = 0` and status `ACTIVE`, and `isWalkIn` cannot be switched off;
   - a posted walk-in sale must have `paidAtSale = grandTotal` and `creditOverride = false`;
   - a walk-in return must have a refund account (`refundAccountId` not null), so it can never credit AR;
   - a payment from the Walk-in Customer is allowed only as an invoice's payment at sale, allocated in full to that invoice in the same transaction (checked at commit). A stand-alone walk-in collection or an unallocated amount is refused.
6. **Below cost** (decisions Q1, Q8): when a sale becomes `POSTED` and any line's net unit price (after item discount and its share of the invoice discount) is below its unit cost, `belowCostApprovalId` must point to an **approved** `PRICE_BELOW_COST` request for that sale, decided by a user who is neither the requester, the creator nor the poster.
7. **Credit override:** `creditOverride = true` ⇒ `creditApprovedById` is set and differs from the poster.
8. **Maker ≠ checker** on approval requests already holds in the database for every approval type.
9. **Rounding:** the round-off limit is checked by the service against the setting, not by a fixed database constraint, so that it stays configurable (decision Q5). As a hard backstop, the database refuses any `roundOff` outside ±৳10.00, the top of the allowed range.
   - **The setting** (decision Q10) uses the existing sensitive-setting mechanism:
     - the server refuses a change without `settings:APPROVE`, through the screen and the API;
     - the value is validated to ৳0.00–৳10.00 with 2 decimal places;
     - every change is written to the audit log with the old and new value and the user.
10. **Rate and discount permissions** (decisions Q1, Q8) are checked in the service, because permissions are not visible to the database.
    - The database does require that every line with `rate ≠ listRate` names its `rateSetById`. Every changed rate is also audited.
    - Discounts need only the invoice permissions. Their effect on cost is guarded by item 6, so no discount, from any user, can reach a posted sale below WAC without an approval.

**Audit log entries:**
- customer create, edit, deactivate and special-price change;
- SR/DSR create, edit, deactivate and reactivate;
- invoice post, reversal and delivery-status change;
- **rate changed from the list price** (old, new, user);
- **below-cost and credit-override requests, approvals and rejections**;
- collection post and reversal;
- allocation changes;
- return post, with the original invoice reference and the refund account (decision Q9);
- refused back-dated documents (`REJECT_BACKDATED`, as in Phase 2);
- changes to `sales.roundOffLimit`: old value, new value and user (decision Q10; existing settings audit);
- refused attempts on controlled actions (for example a below-cost posting without approval).

**Ledger checks (`npm run db:verify`):** new checks that:
- each customer's AR balance equals invoices − collections − returns ± opening balance;
- allocations never exceed invoice or payment totals;
- each invoice's COGS equals the value of its stock movements;
- no walk-in sale is unpaid, and the Walk-in Customer's AR balance is exactly ৳0 (no due, no advance);
- every below-cost line has an approval.

## 4. Permissions
- **Customers** (`customers`): VIEW, CREATE, EDIT, DELETE (deactivate), EXPORT, PRINT. Changing a credit limit needs `customers:EDIT`.
- **SR/DSR list** (`sr`, decision Q2): VIEW to see the list; CREATE to add; EDIT to change, deactivate and reactivate; EXPORT and PRINT. POST and APPROVE are unused until Phase 5.
- **Role defaults** come from the existing catalogue:
  - Admin and Manager: all;
  - Sales Manager: view, create and edit;
  - Accountant: view;
  - Sales Representative: view.
- **Sales orders** (`orders`): CREATE and EDIT drafts; POST = confirm; APPROVE = cancel a confirmed order.
- **Sales invoices** (`sales`):
  - CREATE and EDIT drafts, **including item-level and invoice-level discounts** (decision Q8);
  - POST to post;
  - **APPROVE = may change a rate away from the resolved price** (decision Q1), reverse an invoice, reverse a collection, and decide credit-override and below-cost requests (together with `approvals:APPROVE`);
  - PRINT and EXPORT.
- **Collections:** recording one needs `sales:POST`; reversing one needs `sales:APPROVE`.
- **Sales returns:** `sales:CREATE` for a draft, `sales:POST` to post.
- **Stock counts:** `stock:CREATE` and `stock:EDIT` to count; `stock:APPROVE` (not the counter) to approve.
- **Settings (decision Q10):** `sales.roundOffLimit` is a **sensitive** setting, like the overdraw policy.
  - It is changed only by users whose role is Admin or Super Admin and who hold `settings:APPROVE`. A custom role with `settings:APPROVE` is refused (owner's Q10 clarification).
  - Other users see it read-only. The server refuses their changes, including direct API requests.
  - Range ৳0.00–৳10.00; default ৳1.00. Every change is audited.
- **Walk-in returns (decision Q9):** need the same `sales:CREATE` / `sales:POST` as other returns, but only the refund-to-money-account option exists. No permission allows crediting the Walk-in Customer.
- **Below-cost approval:** no role or permission exempts a user from it. Holding `sales:APPROVE` lets a user *decide* another person's request, never their own.
- **Self-approval is never possible:** no permission, including Super Admin, lets a user decide their own request.

## 5. Tests and verification (same standard as Phase 2)

**Unit:**
- invoice maths: rounding, discount apportionment, net unit price, round-off limits, the VAT path;
- price resolution: special price with validity dates, tier fallback;
- ageing buckets.

**Integration (real PostgreSQL), including every one of the ten decisions:**

| Decision | Tests |
|---|---|
| **Q1 rates** | A user without `sales:APPROVE` changing a rate is refused (screen and API, at save and at posting), including posting a rate attributed to someone else. A list-price change between draft and posting is applied to unchanged lines. A user with it can change it, and the change is audited. A below-WAC line is refused without approval, also when an Admin or Super Admin enters it and also when a discount causes it. Approval by the same user, the creator or the poster is refused, and the database refuses a posted below-cost sale with no valid approval. Approval is voided when the rate changes, and refused again when WAC rises after approval. Rejection leaves the draft unposted. |
| **Q2 SR/DSR** | Create, edit, deactivate and reactivate; mobile validation; an inactive SR/DSR cannot be selected; orders, invoices and collections store the SR/DSR; an order's SR/DSR passes to the invoice; no journal line is added for the SR/DSR; permission checks for `sr`. |
| **Q3 no reservation** | A confirmed order leaves stock unchanged. Pending order quantity is shown. An order larger than stock can be confirmed, but its invoice is refused at posting. Two orders competing for the last unit: only one invoice posts. |
| **Q4 returns** | A return without an invoice is refused, and so is one against a draft, reversed or other customer's invoice. Quantity above sold − earlier returns is refused (also over several returns and by direct SQL). The credited price equals the invoice's net rate including the discount share. Stock comes back at the original cost. A damaged return does not restock. |
| **Q5 round-off** | With the default, ±1.00 is accepted and 1.01 is refused, at save and at posting. A new limit set by an Admin is applied to new invoices and re-checked at posting. The database refuses a round-off beyond ±10.00 by direct SQL. |
| **Q6 walk-in** | A walk-in sale that is partly paid, unpaid or overpaid is refused. No credit override is possible. Setting a credit limit, deactivating, or switching off `isWalkIn` is refused by the service and by direct SQL. |
| **Q7 thermal** | The receipt page renders all invoice fields at 80 mm (also an e2e screenshot check). |
| **Q8 discounts** | An invoice creator without `sales:APPROVE` can apply item and invoice discounts. A discounted invoice whose net prices stay at or above WAC posts normally, subject to the other rules. An item discount, an invoice discount, or both together, that takes a line's net price below WAC is refused without approval, and an apportioned invoice discount that tips just one line below WAC is caught. An Admin and a Super Admin entering such a discount are refused just the same. Direct API requests get the same refusals. After an independent approval it posts. Changing a discount after approval voids the approval. A discount above the line or subtotal is refused. |
| **Q9 walk-in returns** | A walk-in return is refunded through a money account: cash, bank and mobile banking each tested. The Walk-in Customer's AR balance stays ৳0, with no credit or advance. A refund that would overdraw the account is refused under the Block policy. A direct service or API request to credit the Walk-in Customer, or to record a walk-in collection, is refused, and so is the same by direct SQL. The return keeps its invoice reference and audit entry. Reversing a walk-in invoice refunds its payment at sale and leaves no balance. |
| **Q10 round-off setting** | An Admin with `settings:APPROVE` can set 0.00, 1.00 and 10.00. Every change is in the audit log with old and new value and user. −0.01, 10.01 and values with more than 2 decimals are refused. Manager, Accountant and Sales Manager users cannot change it, neither through the settings screen nor by direct API request, and the value is unchanged afterwards. The default after a fresh seed is 1.00. |

Also covered:
- cash, credit and due sales, and the credit limit with override (maker ≠ checker);
- selling more than stock and a back-dated sale (Option A);
- collections with oldest-first and chosen allocation, overpayment credit and duplicates;
- refunds with the overdraw policy;
- reversals, including those refused when something depends on the invoice;
- order → partial → full invoice;
- stock count → adjustment;
- low-stock notifications;
- immutability guards by direct SQL;
- `db:verify` after each scenario.

**E2E (Playwright):**
- wholesale credit sale with an SR/DSR → delivery → collection → return;
- retail walk-in cash sale with the 80 mm receipt;
- rate change refused for a sales user and allowed for a manager;
- a discount by a sales user that stays above cost posts, and one that goes below cost waits for approval;
- a walk-in return refunded to cash;
- the round-off setting read-only for a non-Admin and editable by the Admin;
- below-cost sale approved by a second user;
- credit override approved by a second user;
- order → invoice;
- stock count.

**Migrations:** fresh database and upgrade from the Phase 2 `main`, both with schema diff, seed twice and `db:verify`. Plus the migration-order CI check. Both CI jobs must pass.

## 6. Delivery steps (after authorisation; each committed and pushed to `phase-3`, draft PR)
1. **Customers** (including the Walk-in rules) and the **minimal SR/DSR list**: screens, special prices, ledger, statement, due and ageing.
2. **Sales invoices:** draft, post, rate and discount rules, round-off (with its setting), print (A4 + 80 mm), delivery status, credit-override and below-cost approvals.
3. **Collections and allocations;** reversals of invoices and collections.
4. **Sales returns,** including the walk-in refund rule.
5. **Sales orders** and order → invoice.
6. **Stock count sheets, low-stock notifications,** dashboard and registers.
7. **Full verification,** docs, report to the owner. No merge without the owner's approval.

**Documentation updated in the first Phase 3 commit**, so the repository matches these decisions:
- **docs/WORKFLOWS.md §5.1:** replace "user may edit rate only with sales.EDIT_PRICE … selling below cost needs APPROVE" with decision Q1. **§5.2:** add the discount permission, the round-off limit and setting, and the walk-in payment and return rules. **§2.2 (postings table):** note the walk-in return refund.
- **docs/PHASE1_PLAN.md §4:** add the ten Phase 3 decisions (Q1–Q10) to the binding-decisions table.
- **DEVELOPMENT.md:** status (Phase 2 merged in `babd16f`, no longer "draft"), a Phase 3 section, decisions log, and the "carried over" list.
- **README and docs/DATABASE.md:** the new migration, constraints and setting.

---

## 7. Owner's decisions (all ten finalised 15-12-2026)

| # | Decision | Where it is applied |
|---|---|---|
| Q1 | **Invoice rate changes:** only users with `sales:APPROVE` may change a rate away from the resolved list price or customer special price; others use the resolved rate. Any selling rate below current WAC always needs independent second-person approval, whatever the user's permissions; maker and checker are different users. | §1.4, §1.7, §2.2, §3 (items 6, 10), §4, §5 |
| Q2 | **Minimal SR/DSR list in Phase 3:** Name, Type, Mobile Number, Active Status. Orders, invoices and collections can reference the SR/DSR. Commission, targets, SR receivables, field-cash deposits and the full SR/DSR module stay in Phase 5. | §1.2, §1.3, §1.5, §2.4, §4, §5 |
| Q3 | **No stock reservation** for confirmed orders. Stock on hand and pending order quantity shown for information; stock checked only when the invoice is posted; no-negative-stock stays absolute. | §1.3, §2.5, §5 |
| Q4 | **No sales return without an invoice.** Every return references a posted invoice; quantity, credited price and original cost validated against the invoice and earlier returns. | §1.6, §3 (item 3), §5 |
| Q5 | **Round-off limit:** default ±৳1.00 per invoice; configurable setting; allowed range ৳0.00–৳10.00. | §1.4, §2.3, §3 (item 9), §4, §5 |
| Q6 | **Walk-in Customer is cash-only:** credit limit ৳0, full amount paid at posting, cannot become a credit customer or be deactivated. | §1.1, §1.4, §1.7, §2.3, §3 (item 5), §5 |
| Q7 | **80 mm thermal receipt** through browser print CSS; no 58 mm in Phase 3. | §1.4, §5 |
| Q8 | **Discount permission:** any user who may create invoices may apply item-level and invoice-level discounts without `sales:APPROVE`. Discounts follow the existing calculation and apportionment rules and are included in the net unit price for the below-WAC check. A net price below current WAC needs independent second-person `PRICE_BELOW_COST` approval, regardless of role or permissions; discounts cannot bypass it. | §1.4, §1.7, §2.2, §2.3, §3 (items 6, 10), §4, §5 |
| Q9 | **Walk-in returns:** always refunded through a money account (cash, bank or mobile banking) under the existing money-account and overdraw controls; the Walk-in Customer is never credited and never holds an advance or credit balance; the original invoice reference and return audit trail are kept. | §1.1, §1.4, §1.5, §1.6, §2.3, §2.4, §3 (item 5, audit, ledger checks), §4, §5 |
| Q10 | **Round-off setting permission:** only Admins with `settings:APPROVE` may change `sales.roundOffLimit`; every change audited; range ৳0.00–৳10.00; default ৳1.00; non-Admins refused in the UI and at the server/API; the existing sensitive-setting and audit principles apply. | §2.3, §3 (item 9, audit), §4, §5 |

## 8. Remaining points to confirm
**No business decisions are open.** Q1–Q10 are all finalised (§7). Nothing here blocks the start of Phase 3.

Technical clarifications made while revising this plan. They follow from the decisions and are recorded so they can be checked:
1. **Reversing a cash invoice.** The earlier wording ("no collection allocated") would have blocked reversing any invoice paid at sale, because that payment is itself an allocation. Now an invoice's own payment at sale is reversed with it (money refunded, overdraw policy applies). Only allocations from later, separate collections block a reversal (§1.4).
2. **Walk-in payments.** A walk-in sale still records its payment at sale (so it appears in the cashbook, as for every cash sale). The database accepts a walk-in payment only in that form, fully allocated to its invoice (§3, item 5).
3. **Round-off backstop.** Besides the service check against the setting, the database refuses any round-off beyond ±৳10.00, the top of the allowed range. It cannot conflict with the configured limit (§3, item 9).
4. **"Admin" in Q10** means a user whose role is Admin or Super Admin *and* who holds `settings:APPROVE` (owner's clarification of 15-12-2026). A custom role given `settings:APPROVE` is refused for this setting.

## 9. Risks
- **Back-dated sales.** Under Option A a sale dated before a later stock movement is refused. Day-end entry of the day's sales after the next morning's purchase would hit this. Users enter sales on the day, or re-date to today, which the existing button offers.
- **Below-cost approvals and changing WAC.** WAC can rise between approval and posting. The posting re-check (§1.7) refuses a larger loss than was approved, which may occasionally need a second approval.
- **Credit balance vs. new invoices.** Allocating an old overpayment to a new invoice must not double-count. It is an allocation only (no journal), guarded by the allocation trigger.
- **Volume.** Invoices and ledgers are the busiest tables. Composite indexes exist; ledger queries are paged, and running balances are computed per page from an opening figure.
- **Printing.** Thermal printers differ. Print CSS is tested on Chromium; the owner should test on the actual printer.
