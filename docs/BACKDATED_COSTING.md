# Back-dated stock documents and weighted average cost

Status: **analysis and proposal; nothing implemented yet. The owner's decision is needed.** (Phase 2 final review, 15-12-2026)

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

**Decision needed from the owner:**
- approve Option A (or choose B or C);
- confirm that a refused back-dated purchase should be entered at today's date.
