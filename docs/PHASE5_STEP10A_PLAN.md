# Phase 5 Step 10a — Reversal of a commission payment: design

> **Status:** **IMPLEMENTED (§9) and APPROVED by the owner, 22-12-2026 ("Approve 10a, start 10b").** The design, its two migrations (§4), OD-38 (a) and OD-39 (a) were approved the same day ("Accept OD, build 10a").
>
> **Closes:** open item G7 of `docs/PHASE5_PLAN.md` §19. Patterns: salary payment reversal (Step 6d) and R1 (Step 3R).

---

## 1. Today

A commission payment is `Dr 2300 Commission Payable (rep) / Cr money account`. It never changes and the database refuses any reversal of its journal (`jes_commission_not_reversed`). A payment to the wrong rep, from the wrong account or with a wrong amount therefore stays wrong for good.

## 2. Rules

| # | Rule | Source |
|---|---|---|
| 1 | The payment and its journal lines never change. The correction is a **separate reversal document**, number `CPR-`, always for the full amount; a payment is reversed at most once. The right payment is then recorded as a new one | Standing rule; R1 (2), (8) |
| 2 | Journal: the mirror, `Dr the same money account / Cr 2300 (same rep)`, source `REVERSAL`. The payment's journal gets status `REVERSED`, as for every reversal | R1 |
| 3 | `sr:APPROVE` **and** `accounting:APPROVE`, and a reason of at least 5 characters. Default roles with both: Super Admin, Admin, Accountant. **No new permission** | R1 (3) |
| 4 | Amount ≤ `posting.journalApprovalThreshold`: reversed at once, **never by the user who recorded the payment** | OD-36; R1 (4), (5) |
| 5 | Amount above it: an approval request; another user decides, and approving reverses in the same transaction | OD-36; R1 (4), (6) |
| 6 | Date: the payment's date while its period is open, otherwise today. A payment of a closed financial year is not reversed | D8, D13 |
| 7 | Money comes **in**, so the overdraw policy does not apply. 2300 goes **up**, so its floor cannot be broken | — |
| 8 | Posted commission statements stay unchanged and are still never reversed; commission figures and targets do not move | G4, G7 |
| 9 | Every attempt and outcome is audited, refusals included, with the authorization at that moment | R1 (7) |
| 10 | An SR / DSR self-service login sees its own payments and their reversals but cannot reverse | P5-Q5 |

If the money account was closed after the payment, the reversal is refused as every posting to an inactive account is: reopen it first.

## 3. Screens

`/sr/commission/payments`: a **Reverse** button (or **Request reversal** above the limit) for entitled users, with a reason field; the row then shows "Reversed by CPR-… on …, by …, reason", or "Reversal waiting for approval". The recorder of a payment at or below the limit sees no button that cannot work. Requests appear on `/sr/approvals`. The SR statement shows the reversal as its own line; cash book, trial balance and reports follow from the ledger.

API: `POST /api/v1/commission-payments/[id]/reverse` (CSRF, same origin, idempotent; refused for self-service).

## 4. Database: two forward-only migrations

| Migration | Content |
|---|---|
| `20261222000500_phase5_commission_payment_reversal_enum` | Approval type `COMMISSION_PAYMENT_REVERSAL`. Alone, because PostgreSQL cannot use a new enum value in the transaction that adds it |
| `20261222000600_phase5_commission_payment_reversals` | (1) Table `commission_payment_reversals`: number, date, payment, reason, approval, reverser, time, reversal journal; payment, approval and journal each unique; reason check. Amount and rep are read from the payment, not stored twice. (2) Guard: rules 1, 3, 4, 5 and OD-38, OD-39; never updated or deleted; no TRUNCATE. (3) `dms_may_decide` replaced: the new type is added, every other type unchanged. (4) `dms_check_commission_not_reversed` replaced: a payment journal's reversal is accepted **only** when recorded by its reversal document; a statement's is refused as today |

No existing row changes and no existing migration is edited. Migrations: 40 → 42.

**One protection is replaced, not removed:** today every reversal of a payment journal is refused; afterwards every one without its document is refused.

## 5. Application

- `src/server/modules/sr/commission-reversals.ts` (reverse, apply, decide), on the shape of `salary/payment-reversals.ts`; existing `reverseJournal`, `reversalDate`, `auditRefusal`, approvals routing and inbox; `canDecide` and the record-level check kept equal to `dms_may_decide`.
- Two `db:verify` checks change because they assume a payment is never reversed: the payment's journal is `REVERSED` exactly when a reversal document exists; and 2300 per rep = statements − payments + **payment reversals** − offsets + offset reversals.
- **One new check** (57 → 58): each reversal has the mirror journal, the right approval above the limit in force at that time, and was not made by the recorder; the guards are present.

## 6. Tests

- **Integration:** direct at the limit; limit + 0.01 becomes a request; approve and reject; recorder refused; each permission missing; no reason; second reversal, pending duplicate and two at the same moment; original period locked, financial year closed; correct payment afterwards; statement and target figures unchanged; audit of each outcome; self-service refused.
- **Direct SQL:** raw reversal without document, wrong or foreign journal, recorder as reverser, above the limit without approval, reused or foreign approval, UPDATE, DELETE, TRUNCATE; a statement journal still refused.
- **`db:verify`:** clean, and it reports each kind of planted damage.
- **E2E:** pay → reverse → pay correctly, and one request with its approval.
- Upgrade 40 → 42 on a scratch copy; full regression; CI. Existing tests keep their assertions; any that must change because of rule 2 is listed with its reason.

## 7. Decisions of the owner — both (a), 22-12-2026

| ID | Question | Options | Recommendation |
|---|---|---|---|
| **OD-38** | Above the limit, two approved rules differ: **may the user who recorded the payment approve the reversal request made by somebody else?** | (a) **No** — as for salary payments (P5, Q1): the recorder may ask but never decide. (b) Yes — as for SR deposits, collections, write-offs and offsets (O1) | **(a)** — it is a payment of money, and OD-36 took the salary payment as its pattern |
| **OD-39** | **The SR / DSR is inactive now.** The reversal gives them a commission balance again, and an inactive rep may not have one | (a) Refuse; reactivate the rep first, as for write-offs and offsets (R1, §18.3 point 3). (b) Allow and leave a balance on an inactive rep | **(a)** |

## 8. Risks

| Risk | Handling |
|---|---|
| The recorder is the only user with both permissions | Another Super Admin, Admin or Accountant is needed; same as every reversal today |
| The money was really handed over to the wrong person | The reversal says the money is back in the account. It must be recorded only when it is; the dialog says so |
| Replacing two database functions changes something else | Compared for every approval type and role (existing test); the full suite runs |

---

## 9. As built (22-12-2026)

Built as designed. Points for the review:

1. **The database also checks the mirror journal line by line** at COMMIT (`commission_payment_reversals_journal`): the same money account, amount and rep. A linked `REVERSAL` entry with other accounts is refused.
2. **Any user with `sr:VIEW` may see** that a payment was reversed, by whom and why, as for write-offs.
3. **Two test expectations changed**, none weaker: the `db:verify` count 57 → 58 (four files), and the new name of the 2300 check in `phase5-commission.test.ts`. The existing test that a raw reversal of a payment is refused is unchanged and passes.
4. **E2E data:** a statement covers only a month that has ended, so `tests/e2e/earn-commission.ts` makes last month's sale and collection through the application's own services, only in a database named `e2e`.

| Check | Result |
|---|---|
| New integration tests | 9, `tests/integration/phase5-commission-payment-reversals.test.ts` |
| E2E | 88 / 88 (2 new) |
| `db:verify` | 58 / 58 |
| Upgrade 40 → 42 on a database with a commission payment made by the previous commit | No existing row changed; seed twice adds only the `CPR-` number series; no schema difference; 58 / 58 |
| vitest, all 83 files | 890 / 890 |
| Scale test | 53 / 53 |
| `tsc`, `eslint`, build, `npm audit`, migration order | Clean; 0; 42 in order |
| CI on `bc85d45` | Both jobs passed |
