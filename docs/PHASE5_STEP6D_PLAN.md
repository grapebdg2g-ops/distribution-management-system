# Phase 5 Step 6d — Salary payments, Pay sheet, unpaid salary, payment reversal: plan

> **Status:** PLAN — written 21-12-2026. Owner decisions OD-7 – OD-10 **OWNER APPROVED** as recommended (21-12-2026, §10). Branch `phase-5` at `907029f` when written (CI on `907029f`: both jobs succeeded); committed as a plan document only (`b87e14b`).
>
> **Plan approved and Step 6d authorized by the owner on 21-12-2026 ("Approve and implement"). Step 6d is IMPLEMENTED and APPROVED by the owner (21-12-2026, "Approve 6d and migration").** Implementation record: §13. The owner also approved the additive migration `20261221000100_phase5_salary_payment_sheet_lock` (§13.1), implemented 21-12-2026 in `5c965f8` and approved by the owner on 22-12-2026 ("Approve migration fix"). No schema, seed, permission or configuration change. Step 6e not started.
>
> **Steps 6a, 6b and 6c are complete, approved and unchanged** (6c approved 21-12-2026). This plan builds on their database objects and services as they are and modifies none of them, except the small additive changes named in §5.4 (approval routing and the record-level decision check that the parent plan §4.5.1 assigns to 6d).
>
> **Parent plan:** `docs/PHASE5_STEP6_PLAN.md` (revision 4, corrections 4a and 4b). Tags: **[S·] [P·] [Q·] [C·]** = owner approved; **[RECOMMENDED]** = a technical way of carrying out an approved rule, adding no business rule; **[OWNER DECISION OD-·]** = open in §10. OD-1 – OD-6 belong to Step 6c; 6d numbering continues at OD-7.

---

## 1. Scope

**In scope (parent plan §14, row 6d):**
1. **Salary payments** on one sheet line (S5-pay, S6, S10b): partial and full; never above the line's unpaid net.
2. **Pay sheet**: one payment per unpaid line of a posted sheet in one action (parent §5.3 [RECOMMENDED]; details OD-9).
3. **Unpaid salary**: paid / reversed / unpaid shown per line, per sheet and per employee, never stored (parent §5.4; scope OD-10).
4. **Payment reversal** (S9, S10, P5, Q1, Q3; C3): direct at or below the threshold, otherwise a `SALARY_PAYMENT_REVERSAL` request decided by an independent approver; mirror journal; audit evidence.
5. **The app's record-level decision check** for payment reversals and the **record-level parity test** with `dms_may_decide` (parent §4.5.1).

**Out of scope:** masking and per-date / per-account aggregation (S11, P6, C4), salary reports and CSV exports, payslip (S14), audit-viewer masking, Q4 documentation — all **Step 6e**. E2E and final docs — **Step 6f**. Salary menu — stays hidden (OD-5).

## 2. What already exists (6a, unchanged)

| Object | Enforces |
|---|---|
| `salary_payments` (+ guard `dms_guard_salary_payment`, commit check `dms_check_salary_payment`) | Insert only, never changed or deleted, no truncate; the sheet is POSTED; the employee is the line's; `date` ≥ the month's last day; the recorder holds `salary:POST` and is not the payee (S10b, `DMS_SALARY_OWN_PAYMENT`); at commit: journal `SALARY_PAYMENT` = `Dr 2410 / Cr money account`, employee on both lines, same date; Σ paid on the line ≤ net (`DMS_SALARY_OVERPAID`); the employee's 2410 balance ≥ 0 |
| `salary_payment_reversals` (+ guard) | Insert only; one per payment; `salary:APPROVE`; reason; never by the recorder (P5, `DMS_SALARY_RECORDER`) or the payee's login (Q3); the mirror of the payment's journal; ≤ threshold direct, above it an approved `SALARY_PAYMENT_REVERSAL` request for this payment, used once, decided by neither the recorder nor the payee's login |
| `dms_may_decide` | `SALARY_PAYMENT_REVERSAL`: `approvals:APPROVE` + `salary:APPROVE`, and for a real request the decider is not the recorder (P5, Q1) and not the payee's login (Q3); entity must be `SalaryPayment` |
| `dms_salary_line_paid`, `dms_payroll_balance` | Paid per line (payments − reversed payments), 2410 per employee — never stored |
| Journal rules | `SALARY_PAYMENT` and its `REVERSAL` only from these documents; 2410 lines name the employee; 2410 refused for vouchers, expenses, income and opening balances |
| P3 / C2 | A sheet with any payment ever recorded is never reversed as a whole (6c service + 6a guard) |
| `db:verify` | Checks 40 (2410 per employee = posted − paid + reversed), 43 (payments), 44 (payment reversals) |
| Numbering | Document types `SALARY_PAYMENT` (`SLP`) and `SALARY_PAYMENT_REVERSAL` (`SPR`) |
| `canDecide` | Type level for `SALARY_PAYMENT_REVERSAL` (`salary:APPROVE`; 6a) |

**No migration is planned.** The 6a database already enforces every 6d rule. If implementation finds a missing database rule, work stops and the owner is asked before any new migration (forward-only, additive).

## 3. Services (`src/server/modules/salary/payments.ts`, `payment-reversals.ts`)

All writes in `salaryTx` (write key + `dms.actor`), audited, every refusal audited as in 6c (`auditSalaryRefusal`). Errors carry no amounts or employee names beyond what the actor may already see (`salary:VIEW` holders).

| Function | Rules |
|---|---|
| `recordPayment(sheetLineId, {moneyAccountId, amount, date, reference?, note?, overdrawReason?})` | `salary:POST`. Lock the line (`FOR UPDATE`). Sheet POSTED. Not the actor's own line (S10b). Amount > 0, at most 2 decimals, ≤ unpaid (S6; field error "More than the unpaid salary of ৳…"). **Date: from the month's last day to today** (the database's lower bound; no future date, as purchases — [RECOMMENDED]). Active money account. Period lock and closed year through the engine. **Overdraw policy** through the existing `assertFundsAvailable` (override with a reason where the policy allows, audited `OVERDRAW_OVERRIDE`). Number `SLP-…`; journal `SALARY_PAYMENT` `Dr 2410 / Cr money account`, employee on both lines. Audit `PAY` (payment no., sheet no., month, amount, account; authorization evidence). |
| `paySheet(sheetId, {moneyAccountId, date, reference?, overdrawReason?})` | OD-9. `salary:POST`. One payment per line with unpaid > 0, each for its full unpaid amount, same account, date and reference; **one transaction** (all or nothing). The actor's own line is skipped with a notice (parent §5.3); lines with nothing unpaid are skipped. One overdraw check for the total. Returns the payments made and the lines skipped. Audit `PAY_SHEET` plus one `PAY` per payment. |
| `reversePayment(paymentId, {reason})` | `salary:APPROVE`, reason (1–300). Already reversed → refused. Pending request → refused. **Q3:** the payee's login is refused (direct; requesting: OD-7). **Above the threshold** (payment amount > `posting.journalApprovalThreshold`): `SALARY_PAYMENT_REVERSAL` request, entity `SalaryPayment`, entity id = payment id; **the recorder may request** (Q1). **At or below:** direct, never by the recorder (P5) or the payee's login (Q3). Date: Phase 4 **D8** (`reversalDate`: the payment's date while its period is open, else today). Number `SPR-…`; mirror journal. The line's unpaid rises again; the sheet stays POSTED and can still never be reversed as a whole (P3). Audit `REVERSE` / `REVERSE_REQUESTED` with authorization evidence (actor, time, threshold in force, `salary:APPROVE`, Super Admin, path, recorder id). |
| `decidePaymentReversal(approvalId, decision, note)` | Through Approvals `decide()`. `decideApprovalIn` (requester ≠ decider, `canDecide`) **plus the record-level check** (§5.4): decider ≠ recorder (P5), not the payee's login (Q3). Approve = reverse in the same transaction (the approver records it, so the recorder never executes it — Q1). Reject (note required) → `REVERSE_REJECTED`. Refusals audited `REVERSE_REFUSED`. |
| Reads (`salary:VIEW`) | `listPayments` (filters: month, employee, account, status), `getPayment`, `unpaidLines` (lines with unpaid > 0), and paid / reversed / unpaid added to `getSheet`, `listSheets`, `employeeSalaryLines`. |

**Concurrency:** two payments on one line wait on the line lock; the second sees the reduced unpaid (and the commit check is the backstop). Payment vs sheet reversal: the sheet reversal locks the sheet and the payment locks the line; whichever commits second fails on P3 / the line guard (both orders tested). Two reversals of one payment: unique `paymentId` + pending-request index.

## 4. API (`/api/v1`, `handler()`, Zod `strictObject`, CSRF, idempotency keys; SR self-service refused)

| Endpoint | Method | Permission |
|---|---|---|
| `/salary-payments?month=&employeeId=&accountId=&status=` | GET | `salary:VIEW` |
| `/salary-payments` | POST `{sheetLineId, moneyAccountId, amount, date, reference?, note?, overdrawReason?}` | `salary:POST` |
| `/salary-payments/{id}` | GET | `salary:VIEW` |
| `/salary-payments/{id}/reverse` | POST `{reason}` | `salary:APPROVE` |
| `/salary-sheets/{id}/pay` | POST `{moneyAccountId, date, reference?, overdrawReason?}` | `salary:POST` |
| `/salary/unpaid` | GET | `salary:VIEW` |
| `/approvals/{id}/decision` (existing) | POST | unchanged route; `decide()` routes `SALARY_PAYMENT_REVERSAL` + `SalaryPayment` |

`DMS_SALARY_*` database refusals already map through `toAppError` (6c): `OWN_PAYMENT` and `RECORDER` → FORBIDDEN, `OVERPAID` → BUSINESS_RULE.

## 5. Pages and shared modules

### 5.1 Pages (purple / white; every button works; menus stay hidden)
- **`/salary/[id]`** (posted sheet): Paid / Unpaid per line and in total; **Pay** on a line and **Pay sheet** (`salary:POST`; hidden on the actor's own line; Pay sheet lists what it will pay and skip before confirming); the sheet's payments with links. The "Reverse sheet" button stays hidden once any payment was ever recorded (P3, already in 6c).
- **`/salary/payments`** (new tab): register (number, date, month, employee, account, amount, recorder, status Paid / Reversed / Reversal pending) and an **Unpaid** view (lines with unpaid > 0, with Pay). **Pay salary** dialog (posted sheet line, account, amount ≤ unpaid, date, reference).
- **`/salary/payments/[id]`**: payment detail; **Reverse** (`salary:APPROVE`, reason): direct at or below the threshold; above it "Request reversal". For the **recorder** only "Request reversal", and only above the threshold (P5, Q1). Not shown to the **payee's login** (Q3; OD-7). Reversal and pending-request details.
- **`/salary` list:** Paid and Unpaid columns.
- **`/salary/approvals`:** payment reversal requests appear with the record-level blockers (recorder, payee); Approve hidden for them.
- **`/staff/[id]`** salary section: paid / unpaid per month and the employee's payments (`salary:VIEW` only).

### 5.2 Approvals routing (additive, as 6c)
- `decide()` dispatches `SALARY_PAYMENT_REVERSAL` + `SalaryPayment` to `decidePaymentReversal`.
- `approvalLink("SalaryPayment", id)` → `/salary/payments/{id}` (today it would point at `/salary/{id}`, which is a sheet route — fixed in 6d before any such request can exist).
- `SalaryPayment` is already in the salary entity list, so these requests stay out of the general approvals lists.

### 5.3 Notifications [RECOMMENDED]
A payment reversal request is notified only to users who **may decide that request**: active, `approvals:APPROVE` + `salary:APPROVE` (or Super Admin), **not the recorder, not the payee's login, not the requester**. The reason / payload carry payment number and month only — no employee name or amount (as 6c).

### 5.4 Record-level decision check (parent §4.5.1)
`mayDecideSalaryPaymentReversal(db, auth, request)` in the approvals module: decider ≠ the payment's recorder (P5) and not linked to the payee (Q3); request entity must be `SalaryPayment`. Called by `decideApprovalIn` after `canDecide` (for this type only), and used for the Approve button, the salary approvals list and the notification targets. **No other approval type changes.** The general dashboard "for you" count is unaffected (salary entities are not counted there, 6c).

## 6. Accounting

| Document | Journal | Date |
|---|---|---|
| Payment `SLP` | Dr 2410 Salaries Payable (Payroll) / Cr money account, employee on both lines | payment date (month end … today) |
| Pay sheet | one `SLP` journal per line, as above | one date for all |
| Payment reversal `SPR` | mirror: Dr money account / Cr 2410, employee on both lines; source `REVERSAL` | D8 |

Unpaid (never stored) = net − Σ payments + Σ reversed payments; per employee its total equals 2410 (`db:verify` check 40).

## 7. Security and privacy
- Every endpoint `salary:VIEW` / `POST` / `APPROVE`; tested 403 for Manager, Sales Manager, Data Entry, an SR self-service login and a custom role without `salary:VIEW`.
- S10b, P5, Q1, Q3 in the service **and** the database (already in 6a); record-level parity test (§8).
- Payment reversal requests only on `/salary/approvals`; notifications only to users who may decide; no names or amounts in reasons, payloads, notifications or error messages.
- Overdraw override audited with the document label `Salary payment SLP-…` only.
- **OD-5 window grows (OD-8):** payment journals put per-employee amounts on cash / bank ledgers, visible to users with accounting / report / audit view rights until 6e.

## 8. Tests (`tests/integration/phase5-salary-payments.test.ts`, unit additions)

| # | Area | Case | Expected |
|---|---|---|---|
| 1 | S5-pay, S6 | Partial then full payment; a further ৳0.01 | Paid; unpaid 0; refused (service and SQL) |
| 2 | S6 | Two parallel payments for the last taka | Exactly one succeeds |
| 3 | Dates | Before the month's last day; in the future; month end; locked period; closed year | Refused / refused / allowed / refused / refused; nothing recorded |
| 4 | S10b | Own line (single and Pay sheet) | Refused; Pay sheet skips it with a notice |
| 5 | Overdraw | Each policy (BLOCK, APPROVER_OVERRIDE with / without reason, ALLOW) | As Phase 4; override audited |
| 6 | Pay sheet | Mixed lines (partly paid, zero net, own line); one line failing | Correct payments and skips; all or nothing |
| 7 | S9, S10, P5 | Direct ≤ threshold by a non-recorder; by the recorder; by the payee's login | Reversed with mirror journal, unpaid rises / refused / refused (service and SQL) |
| 8 | Q1 | Recorder requests above the threshold; recorder tries to approve; independent approver approves | Request accepted; refused; reversed by the approver |
| 9 | Q3 | Payee's login: direct, approve (and request, per OD-7) | Refused on both sides |
| 10 | Threshold | = threshold direct; + ৳0.01 request | As stated |
| 11 | P3 | Sheet with a payment, later reversed | Whole-sheet reversal still refused |
| 12 | Parity | §4.5.1 record level: independent approver, requester, recorder, recorder-as-requester, payee, no `salary:APPROVE`, sheet-reversal O1 | App = `dms_may_decide` + trigger; each refusal also by direct SQL |
| 13 | Audit | Every attempt and outcome | `PAY`, `PAY_SHEET`, `REVERSE`, `REVERSE_REQUESTED`, `REVERSE_REJECTED`, `REVERSE_REFUSED` with evidence; originals unchanged |
| 14 | Privacy | All new endpoints for non-salary roles; general approvals lists; notifications | 403; not listed; only eligible deciders notified; no names or amounts |
| 15 | Concurrency | Payment vs sheet reversal (both orders); two reversals of one payment | One wins; consistent state |
| 16 | `db:verify` | After the whole workflow | All 47 pass (checks 40, 43, 44 cover payments); tamper tests for a payment over the unpaid net and a reversal by the recorder |
| 17 | Regression | Every existing suite unchanged | Pass |

## 9. Implementation order
1. Services and record-level check; approvals routing and notifications.
2. API.
3. Pages.
4. Tests (§8), full regression, docs (DEVELOPMENT.md 6d row, this plan's status), commit and push; owner review (S15).

## 10. Owner decisions — OWNER APPROVED (21-12-2026)

The owner accepted every recommendation below on 21-12-2026 (for OD-7 and OD-8 the recommendation, not the alternative).

| # | Question | Why it was open | Decision (owner approved 21-12-2026: the recommendation) |
|---|---|---|---|
| **OD-7** | May the **paid employee's own login** *ask* for a reversal of their payment above the threshold (not perform it, not approve it)? | Q3 forbids the payee's login to **reverse** the payment and to **approve** its request; it says nothing about **requesting**. Q1 lets the recorder request; OD-1 as approved in the 6c audit lets an own-line user request a sheet reversal. | **Allow requesting**, refuse performing and approving (service and database already refuse those). Consistent with Q1 and OD-1; an independent approver still decides. *Alternative:* refuse the request too (service only; the database has no request-time rule). |
| **OD-8** | The **OD-5 window grows** with payments: cash / bank ledgers and payment journals show per-employee salary amounts (and the employee on the journal line) to users with accounting / report / audit view rights until 6e. | OD-5 covered 6100 / 2410 sheet journals; P6 (cash / bank masking) is a 6e item. | **Keep the approved order** (masking in 6e) and extend the existing **mandatory deployment restriction** to payments: no real salary payments in any production or shared database, branch not deployed, until 6e is complete. *Alternative:* move the cash / bank masking of salary payment lines into 6d. |
| **OD-9** | **Pay sheet** details. | Parent §5.3 marks Pay sheet [RECOMMENDED] without these details. | One money account, one date and reference for all lines; each line paid its **full unpaid amount**; lines with nothing unpaid and the actor's own line skipped with a notice; **all or nothing** in one transaction (one overdraw check on the total). Partial amounts per line use single payments. |
| **OD-10** | What "unpaid" covers in 6d. | Parent §14 lists "unpaid" in 6d; §9.1 lists the "Salary payable (unpaid)" report (with CSV, total = 2410) among the salary reports, which are 6e. | **6d:** paid / reversed / unpaid on sheet lines, sheets, the staff page, and an on-screen **Unpaid** list on `/salary/payments` (no export). **6e:** the formal report, its CSV / print and its reconciliation total with 2410. |

**[RECOMMENDED] items, no new business rule:** payment date not after today (the purchases rule); overdraw policy reused unchanged; D8 for reversal dates; notifications only to users who may decide (§5.3); `approvalLink` for `SalaryPayment` (§5.2).

## 11. Risks

| Risk | Level | Mitigation |
|---|---|---|
| Salary payment amounts visible in cash / bank ledgers before 6e | Medium | OD-8; mandatory deployment restriction |
| A record-level rule drifts between app and database | Medium | Parity test §8 #12, every refusal also by direct SQL |
| Pay sheet partly applied | Low | One transaction (OD-9); test #6 |
| Payment and sheet reversal race | Low | Locks + 6a P3 guard; test #15 |

## 12. Declarations
- Steps 6a, 6b and 6c are complete, approved and unchanged by this plan.
- **Step 6d is not implemented.** This document is a plan only; no code, migration, schema, seed, test, permission or configuration changed. PR #4 stays Draft.
- Approved decisions are applied as written. Points they did not settle are listed in §10 and were decided by the owner (21-12-2026).

*End of Step 6d plan. OD-7 – OD-10 owner approved as recommended (21-12-2026). Awaiting the owner's approval of the plan and authorization to implement Step 6d.*

## 13. Implementation record (21-12-2026)

Implemented as planned; no migration and no change to any 6a / 6b / 6c database object.

| Area | Files |
|---|---|
| Services | `src/server/modules/salary/payments.ts` (`recordPayment`, `paySheet`, `paySheetPreview`, `listPayments`, `getPayment`, `unpaidLines`, `paidByLine`), `src/server/modules/salary/payment-reversals.ts` (`reversePayment`, `decidePaymentReversal`); paid / reversed / unpaid added to `getSheet`, `listSheets`, `employeeSalaryLines`; payment reversal requests on `salaryApprovals` with their record-level blockers |
| Record-level check (§5.4) | `paymentReversalBlockers` / `mayDecideSalaryPaymentReversal` in `src/server/modules/approvals/service.ts`, called by `decideApprovalIn` for `SALARY_PAYMENT_REVERSAL` only (approve and reject); notification targets exclude the requester, the recorder and every login linked to the payee; `approvalLink("SalaryPayment")` → `/salary/payments/{id}`; `decide()` routes the type |
| API | `GET/POST /api/v1/salary-payments`, `GET /api/v1/salary-payments/{id}`, `POST /api/v1/salary-payments/{id}/reverse`, `GET/POST /api/v1/salary-sheets/{id}/pay` (GET = what Pay sheet would pay and skip), `GET /api/v1/salary/unpaid` |
| Pages | `/salary/[id]` (Paid / Unpaid, Pay, Pay sheet, the sheet's payments), `/salary/payments` (register, Unpaid view), `/salary/payments/[id]`, `/salary` (Paid / Unpaid columns), `/salary/approvals` (payment reversal requests), `/staff/[id]` (paid / unpaid per month, the employee's payments). Menus stay hidden |
| Tests | `tests/integration/phase5-salary-payments.test.ts` (24 tests, §8 cases 1–17) |

**Points found during implementation**

1. **Payment vs whole-sheet reversal race (database level).** The 6a payment guard locks only the sheet line (`FOR UPDATE OF ln`), and the sheet reversal guard locks only the sheet row and checks for payments with a statement snapshot. Two transactions that run at the same moment, one inserting a payment and one inserting the sheet reversal, do not wait for each other in the database. As far as the code shows, both could commit: a payment on a reversed sheet. §3's statement that "whichever commits second fails" holds for the application only after this fix: the payment services take the sheet row `FOR SHARE` before the line, so a payment and a sheet reversal (`FOR UPDATE` on the sheet) now serialize, and the second sees the first (test §8 #15). Writers that bypass the application are not serialized. `db:verify` check 43 ("on a posted sheet line") would report such a payment afterwards. This was found by reading the code; it was not reproduced. **Not changed in the database** (plan §2: a missing database rule goes to the owner). Proposed for the owner's decision: a forward-only, additive migration in which `dms_guard_salary_payment` takes the sheet row `FOR SHARE`. **Owner approved 21-12-2026; implemented** — see §13.1.
2. **6a test updated (assertion, not weakened).** `phase5-salary-foundation.test.ts` expected the database's message when the payee's login decides a payment reversal request through `decideApprovalIn`. The 6d record-level check now refuses first with "This payment is your own salary, so another user must decide its reversal (Q3)". The test now asserts that app refusal. It also writes the same decision by direct SQL and asserts the database's refusal, so both layers are covered.
3. Payment amounts in error messages: only the unpaid amount of the line the actor is paying (`salary:POST` holders). Reasons, payloads and notifications carry the payment number and month only.

### 13.1 Database race fix (owner approved 21-12-2026; implementation approved 22-12-2026)

- **Migration** `20261221000100_phase5_salary_payment_sheet_lock` — forward-only and additive. It does not replace `dms_guard_salary_payment` (unlike the proposal's wording); a new function `dms_lock_salary_payment_sheet()` and BEFORE INSERT trigger `salary_payments_a_sheet_lock` take the sheet row `FOR SHARE` and refuse a sheet that is not POSTED. The trigger name sorts before `salary_payments_guard`, so it fires first and the database locks the sheet before the line, the order the services use. The effect is what was proposed; the form follows the 6c precedent of not replacing earlier objects.
- **Behaviour.** A sheet reversal holds the sheet row `FOR UPDATE`; a payment insert now waits for it and, once it commits, reads REVERSED and is refused (`DMS_SALARY_INVALID`). A payment holds the row `FOR SHARE`; a sheet reversal waits for it and then finds the payment (P3, `DMS_SALARY_SHEET_PAID`). Two payments on one sheet do not wait for each other at the sheet.
- **db:verify** stays at 47 checks: the staff and salary protection check also requires `salary_payments_a_sheet_lock` (present and enabled).
- **Tests** (`phase5-salary-payments.test.ts`, concurrency, 2 new → 26): each writes one side past the services and holds it uncommitted, shows the other side waiting on a lock (`pg_stat_activity`), then commits and expects the refusal and a consistent state. With the migration removed both tests fail (nothing waits).
- **Upgrade** checked on a scratch database (dropped afterwards): the 35 earlier migrations and the seed, db:verify reports only the missing trigger, then the new migration, db:verify 47/47. The development database was not touched.

