# Back-dated stock documents and weighted average cost

Status: **Option A approved by the owner and implemented (15-12-2026).** Sections 1–4 are the analysis as written for the decision; section 5 describes what was built.

## 1. How it works today

- Stock is valued at perpetual weighted average cost (WAC), calculated in **posting order**.
- Each movement stores the running quantity and the average cost after it (`qtyAfter`, `avgCostAfter`).
- A stock document dated before a product's latest movement is "back-dated". It needs an Admin's approval (decision 7, setting `stock.backdatedRequiresApproval`).
- Once approved, it is posted like any other document: the stock is valued at **today's** running average, and the journal is dated on the document's date.
- Posted movements and journals are never edited (immutability triggers). Corrections are new entries.

## 2. What goes wrong

Measured with the real code (throwaway test, 15-12-2026):

| Date | Document (posted in this order) | Today: posting order | Correct: date order |
|---|---|---|---|
| 01-12 | Purchase 10 @ ৳100 | 10 units, ৳1,000, avg 100 | same |
| 10-12 | Loss 5 units | issued at avg 100 = **৳500** | issued at avg 115 = **৳575** |
| 05-12 | Purchase 10 @ ৳130 (back-dated, Admin-approved) | 15 units, ৳1,800, **avg 120** | 15 units, ৳1,725, **avg 115** |

### Risk 1: costs of later issues stay wrong
- **Symptom:** every issue dated after the back-dated document keeps the cost it was given before.
- **Effect in the example:** Stock Loss is understated by ৳75 and Inventory overstated by ৳75. The current average cost (120) is wrong, and every future issue inherits the error.
- **Why it matters more later:** in Phase 3 the same happens to **COGS and gross profit** on every sale after the back-dated date, and to the cost used for sales returns.
- **What stays right:** the books still balance and Inventory GL still equals the stock ledger. Both are wrong by the same amount, so the ledger checks cannot detect it.

### Risk 2: stock can be negative on past dates
- **Symptom:** the stock check compares against **today's** quantity.
- **Example:** a loss of 3 units back-dated to 30-11, before any stock existed, was accepted. "Stock as of 30-11" now shows −3 units valued at −৳360, and that value even uses the later average cost.
- **Also affected:** the same applies to back-dated purchase returns and, in Phase 3, sales.

### Risk 3: stock cards read wrong in date order
- **Symptom:** `qtyAfter` / `avgCostAfter` on movements after the back-dated date were written before it existed.
- **Effect:** read in date order, the running balances jump.

### Risk 4: reports for closed periods change silently
- **Symptom:** once Phase 4 adds period closing, a back-dated document lands in a period whose reports may already have been issued.

The Admin approval only controls **who** may back-date. It does not make the costing correct.

## 3. Options

### Option A: strict posting restriction (recommended now)
Allow a back-dated stock document only when it cannot disturb anything already posted:
1. **No later issues:** none of its products has an **outbound** movement (loss, damage, purchase return, later a sale) dated after the document's date. If only inbound movements follow, WAC is unaffected: the current average (total value ÷ quantity) is the same in any order, and no issue was costed wrongly.
2. **Never negative on any date:** an outbound back-dated line must leave the quantity ≥ 0 on its date and **every later date**. This is the same date-ordered check as the new cash overdraw control.

Anything else is refused with a clear message:
- the user posts the correction **with today's date**; or
- they reverse the later documents first, while those are still reversible.

The Admin approval stays as an extra gate.

- **Pros:**
  - small and fully testable (about 1 day including tests);
  - no posted record is touched;
  - WAC stays exact;
  - fixes Risk 2 completely and Risk 1 by prevention.
- **Cons:**
  - a genuinely missed old purchase must be entered at today's date. Its value is right, but the cost of goods already issued in between is not restated.
  - Risk 3 remains, cosmetic only, for back-dated *inbound* documents.

### Option B: re-costing (recalculation) engine
When a back-dated document is approved:
1. replay every movement of the affected products in date order from that date;
2. recompute the correct cost of each later issue;
3. post the differences as new **revaluation entries**: zero-quantity value movements, with a matching journal Dr/Cr COGS or Stock Loss ↔ Inventory.

Requirements:
- posted movements and journals are never edited; corrections are new entries with a link to what they correct;
- everything happens in one transaction with all affected product rows locked;
- corrections that fall in a closed period are dated in the first open period;
- sales returns must use the restated cost;
- reports must show the revaluation entries;
- performance must be bounded, since one back-dated document can touch thousands of movements.

- **Pros:** exact historical COGS and stock values.
- **Cons:**
  - the most complex and risky change in the system;
  - it touches the posting engine, COGS (Phase 3), period closing (Phase 4) and every report;
  - an error here quietly corrupts many past figures;
  - should only be built with sales in place and extensive tests (about 1–2 weeks).

### Option C: block back-dating entirely
Refuse every stock document dated before the product's latest movement.

- **Pros:** simplest.
- **Cons:**
  - also blocks harmless cases, such as entering two purchases from the same week out of order;
  - stricter than the business decision that Admins may approve back-dating.

## 4. Recommendation
1. **Now (before Phase 3):** implement **Option A**.
   - It closes the negative-stock hole (Risk 2) and prevents wrong issue costs (Risk 1) without touching posted data.
   - It becomes more important once sales post COGS daily.
2. **Phase 4:** add **period locking** (no posting into a closed month), as already planned. This addresses Risk 4.
3. **Option B** only if the business later needs exact restated COGS for old periods. Plan it as its own phase after sales and accounting are stable.

## 5. Implemented (Option A as approved, 15-12-2026)

The owner approved Option A in a stricter form: refuse a back-dated document if **any** stock movement of its products, not only an outbound one, is dated after the document's date.

1. **The rule:** `assertNotBackdated` (`src/server/posting/backdating.ts`) is called by the stock engine (`planStock`) after the inventory rows are locked.
   - Every stock document is covered: purchases, purchase returns, stock adjustments, opening stock and purchase reversals.
   - The submit step of an adjustment checks it too, so a back-dated adjustment never reaches a checker.
2. **Never negative on any date:** no movement can be dated before a later one, so the quantity after posting is also the quantity on every later date, and the existing stock check covers all dates.
   - There is no exception: the setting *Allow negative stock* was removed on 15-12-2026, and database constraints refuse negative quantities.
3. **Today's date instead:** the refusal names the products and their last movement dates.
   - Purchases and purchase returns accept `useTodayDate`; adjustments accept it on submit. The document is re-dated to today and posted (or submitted).
   - The screens show a button "Change the date to DD-MM-YYYY and post".
4. **Audit:** every refusal is written to the audit log as `REJECT_BACKDATED` with the reason, the date and the products.
   - It is written outside the rolled-back posting transaction, so it is kept.
   - A re-dated document's `POST` entry records `dateChangedFrom`.
5. **Removed:** the Admin-approval path for back-dated stock and the setting `stock.backdatedRequiresApproval`, since an approval could no longer let a document post.
   - Pending `BACKDATED_STOCK` requests were closed by the migration.
6. **Tests:** `tests/integration/backdating.test.ts`.
   - Cases: the measured example, past-negative stock, purchases, returns, adjustments (at submit and while waiting), mixed products, same-day dates, and the engine-level check.
   - The e2e test "a back-dated purchase is refused and can be posted with today's date".

Risks 1–3 are closed for new documents. Risk 4 (closed periods) waits for period locking in Phase 4.
