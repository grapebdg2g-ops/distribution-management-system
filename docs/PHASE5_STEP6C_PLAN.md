# Phase 5 Step 6c — Salary structures, sheets, approval = posting, whole-sheet reversal: plan

> **Current status (21-12-2026):** **IMPLEMENTED** — authorized and committed in `727be62`; final audit, corrections and verification recorded in §12. **Owner approved 21-12-2026** (implementation and audit corrections). PR #4 stays Draft. The status notes below are kept as written when the plan was approved.
>
> **Status (as written):** PLAN — owner decisions OD-1 – OD-6 **OWNER APPROVED** as recommended (20-12-2026, §10.1). Implementation not authorized yet. Written 20-12-2026. Branch `phase-5` at `333212a` (equal to `origin/phase-5`; CI on `333212a`: both jobs succeeded) when written; committed as a plan document only.
>
> **Step 6c is NOT implemented.** No code, migration, schema, seed, test, fixture, permission or configuration was written or changed for this plan. The owner approved the recommendations for OD-1 – OD-6 on 20-12-2026 (§10.1). Implementation starts only after the owner's separate, explicit authorization (S15, C7).
>
> **Steps 6a and 6b are complete and unchanged** (`5acb43f`, documented in `1c6146f`). This plan builds on their database objects as they are. It re-implements and modifies none of them: no 6a / 6b migration is edited, no 6a / 6b function or trigger is replaced, and the P2 guard of 6b is not re-implemented.
>
> **Parent plan:** `docs/PHASE5_STEP6_PLAN.md` (revision 4 with corrections 4a and 4b). Every rule below cites its decision there. Tags as in that plan: **[S·]**, **[P·]**, **[Q·]**, **[C·]** = owner approved; **[RECOMMENDED]** = a technical way of carrying out an approved rule, adding no business rule; **[OWNER DECISION OD-·]** = not settled by any approved document, open in §10.

---

## 1. Scope and exclusions

### 1.1 In scope (parent plan §14, row 6c)
1. **Salary structures:** create, edit before first use, history. Includes the Q2 rule (no structure for an employee who is inactive without an exit date).
2. **Salary sheets:**
   - generate a month;
   - edit draft lines with one-time components;
   - recalculate;
   - submit, which opens the private `SALARY_SHEET` request;
   - reject, which returns the sheet to draft.
3. **Approval = posting** in one transaction (P4, P7, S7, S10b), with journal `Dr 6100 / Cr 2410` per employee, dated the month's last day.
4. **Private salary approvals:**
   - the `/salary/approvals` inbox;
   - salary requests kept out of the general approvals lists;
   - salary notifications only to salary approvers.
5. **Whole-sheet reversal** (S8, P1, P3, O1): direct at or below the threshold; above it, a `SALARY_SHEET_REVERSAL` request decided through the 6a `canDecide`.
6. **Salary pages:** sheets, structures, salary approvals. The staff profile's salary tab shows structures and sheet lines only.
7. **Tests, `db:verify` reuse plus the OD-1 check of §4 (count 47 → 48, pins reported before they change), docs.**

### 1.2 Excluded from 6c

| Item | Where it belongs |
|---|---|
| Salary payments, "Pay sheet", unpaid amounts, payment reversals, the record-level payment-reversal check and its parity test | 6d |
| Masking and per-date / per-account aggregation in ledgers, journals, statements, reports, CSV and the audit viewer; the Q4 test | 6e (see OD-5 for the 6c → 6e window) |
| Salary reports, CSV export, sheet print layout, payslip | 6e (S14) |
| Menus (`DELIVERED_PHASE = 5`), E2E, the final docs | 6f / Step 9 |
| PDF / XLSX | Step 8 |
| Advances, attendance, tax, PF, NID | Out of Phase 5 (P5-Q18) |

No button for an excluded feature is shown in 6c, so every visible button works.

---

## 2. Approved decisions used (references only; none reinterpreted)

| Topic | Decisions (parent plan section) |
|---|---|
| Formula, no float | B4, M7 (§3.1), §6.1 |
| Structures, effective date, no proration | S2, S4 (§3.2), §4.2, §6.2 |
| Eligibility | S5 (§3.2), §6.3; P2 / Q2 (§3.4, §3.5) |
| Workflow, makers | S3, S7 (§3.2); P4, P7 (§3.4); §4.3, §6.4, §6.5, §7.2 |
| Own salary | S10b (§3.2), §7.3 |
| Accounts | S1 accounts (§3.1), §5.1, §5.2, §5.5, §5.6 |
| Whole-sheet reversal | S8 (§3.2); P1, P3 (§3.4); C2 (§3.3); O1 (§3.1); §4.5, §6.6 |
| Privacy | P5-Q19, B2 (§3.1); S11, S13 (§3.2); C4, C6 (§3.3); §7.4 |
| Parity | §4.5.1 (correction 4a) |
| Review | S15, C7 |

**What 6a already enforces in the database** (`20261220000900_phase5_staff_salary`, read for this plan). 6c builds on these unchanged:
- Structures (`dms_guard_salary_structure`, `…_component`): first-of-month only; gross ≥ 0; amount > 0; never deleted; `salary:CREATE`; Q2; locked once a SUBMITTED or POSTED line used the structure, or once such a sheet covers the month.
- Sheets (`dms_guard_salary_sheet`):
  - inserted only as DRAFT, by a `salary:CREATE` user, never for a future month;
  - allowed transitions: DRAFT → SUBMITTED (with its own pending `SALARY_SHEET` request, whose requester is the submitter); SUBMITTED → DRAFT (only when that request is REJECTED or CANCELLED); SUBMITTED → POSTED; POSTED → REVERSED (only with a reversal document);
  - SUBMITTED → POSTED requires: the approved request decided by `approvedById`, which passes `dms_may_decide`; no maker (creator, last calculator, submitter, any recorded editor) as approver (S7); no approver with their own line (S10b); `dms_dhaka_today() > periodEnd` (P7); a journal present.
- Columns and indexes:
  - `ss_state` check: there is no `APPROVED` status (P4);
  - partial unique index, one non-reversed sheet per month;
  - `approvalId` and `journalEntryId` unique.
- Commit-time checks:
  - `dms_check_salary_sheet` refuses a sheet with no line with pay, a stale line (structure, gross, recurring components or employee dates changed) and a journal not equal to the lines (source SALARY, dated `periodEnd`, employee on every line);
  - `dms_check_salary_line_sums` checks component sums;
  - `dms_check_salary_sheet_decision`: a `SALARY_SHEET` request is approved only together with the posting, and rejected only together with the return to draft (P4).
- Lines and components change only on a DRAFT, by the transaction's `dms.actor` holding `salary:CREATE`, who is recorded in `salary_sheet_editors` (S7). Eligibility and the structure in force are checked on every line write. An adjustment names an earlier POSTED sheet.
- Sheet reversal (`dms_guard_salary_sheet_reversal`): POSTED only; refused if any `salary_payments` row ever existed (P3); `salary:APPROVE`; the mirror of the sheet's own journal; threshold on the journal total; at or below it, not by `approvedById`; above it, an approved `SALARY_SHEET_REVERSAL` request (O1 allowed). The sheet must be REVERSED at commit.
- Journals: every line of a salary entry names the employee; 2410 only from salary entries; a SALARY entry is recorded by its sheet; a REVERSAL of one only by its reversal document; vouchers, expenses and income refused on 2410.
- `dms_may_decide`: `SALARY_SHEET` and `SALARY_SHEET_REVERSAL` need `approvals:APPROVE` and `salary:APPROVE`. The approval trigger refuses requester = decider and is immutable (Phase 4 integrity migration).

---

## 3. Implementation sequence (after authorization)

Each step ends with its tests green before the next begins.

1. **Shared helpers** (`src/server/modules/salary/`):
   - `setSalaryActor(tx, userId)` — `set_config('dms.actor', userId, true)`. It is the first statement of every salary transaction, after `attestTx`, and is called only with the authenticated `auth.user.id`.
   - The month helpers: `monthStart`, `periodEnd` and `approvableFrom = periodEnd + 1`, plus the Asia/Dhaka today from `src/lib/dates.ts` (`todayISO`).
   - Money with `dec()` (no float).
2. **Structures service + API + page.**
3. **Sheet service:** generate, edit line / components, recalculate, submit. Then the API and pages.
4. **Approvals plumbing (shared module, additive only):**
   - salary entities excluded from the general lists;
   - `approvalsInbox` / `approvalLink` for `SalarySheet` / `SalarySheetReversal`;
   - the salary notification target;
   - `decide()` dispatch for `SALARY_SHEET` and `SALARY_SHEET_REVERSAL`.
5. **`decideSalarySheet`:** approve = post, or reject = back to draft.
6. **Whole-sheet reversal:** direct, request, and `decideSheetReversal`.
7. **`/salary/approvals`** page and API.
8. **Tests** (§9), the full regression, and the docs rows (DEVELOPMENT.md 6c row, docs/DATABASE.md §12 for the OD-1 migration of §4).
9. **Report, then stop** (S15).

---

## 4. Schema and migration outline

**Baseline: no migration and no schema change.**
- 6a's tables, enums, guards and `dms_may_decide` already cover every approved 6c rule (§2).
- `prisma/schema.prisma` already has the salary models.
- The seed already has SAL / SAR numbering and 2410.

**OD-1 (owner approved: S10b extends to whole-sheet reversal) needs database enforcement**, so one new forward-only migration is added:
- name `20261220001100_phase5_salary_sheet_rules`, sorting after `20261220001000`;
- **additive triggers only**, each named in docs/DATABASE.md §12. It **replaces no 6a / 6b function or trigger**, so 6a / 6b stay unchanged.
- OD-1: a constraint trigger on `salary_sheet_reversals` and one on `approval_requests` for `SALARY_SHEET_REVERSAL` decisions refuse a user linked to an employee on the sheet. `dms_may_decide` is not replaced; record-level parity is then defined against the new trigger (§6.3).
- OD-3 (owner approved as recommended) is enforced in the application only: generate and recalculate always include every eligible employee with a structure, there is no "remove line", and submit refuses a missing one. No database check is added for it.
- `db:verify` gains one check per added rule, and its count pins change (verify-ledgers, phase5-targets). Each is reported before it is changed.

**OD-2 needs no migration.**
- The service calls 6a's own `dms_record_salary_editor(sheetId)` (`SELECT …` with `dms.actor` set) at submission and at every recalculation, while the sheet is DRAFT.
- The submitter and every recalculator are then permanent rows in `salary_sheet_editors`. The 6a sheet guard already refuses every editor as approver.

---

## 5. API, service and UI outline

### 5.1 Services (`src/server/modules/salary/`)
Every write:
- runs in one `withTx` (write key, ReadCommitted) with `setSalaryActor`;
- locks first (`SELECT … FOR UPDATE` on the sheet, or the per-employee advisory lock that 6a's guards also take);
- reads employees with explicit `select` only (S13);
- uses idempotency keys on POST.

| Function | Rules |
|---|---|
| `createStructure`, `updateStructure`, `listStructures(employeeId)` | `salary:CREATE` / `VIEW`. `effectiveFrom` is a month's first day. Gross, and each component name (1–80, trimmed), type, amount (> 0, at most 2 decimals; more decimals are a field error, never rounded) and note (≤ 300). The structure must not be locked. Q2 is checked first with the message "Enter this employee's exit date before adding a salary structure." There is no delete. Audit `CREATE` / `UPDATE` with before / after. |
| `generateSheet(month)` | `salary:CREATE`. Month ≤ the current Dhaka month (S3). Under `pg_advisory_xact_lock(hashtext('salary_month:'||month))`, refused if a non-reversed sheet exists (the partial unique index is the backstop; P2002 → CONFLICT "A salary sheet for {Mon YYYY} already exists"). One line per eligible employee with a structure in force (S5, §6.3): gross, plus recurring components copied as a snapshot (`recurring = true`). Employees who meet the dates but have no structure are returned as **`Not included — no salary structure`** (S5) and are not stored. Audit `GENERATE` with sheet number, month and employee count (no amounts). |
| `editLine(sheetId, lineId, components)` | DRAFT only. Version check (`calculatedAt`, or a sheet `updatedAt` read under lock). Adds, changes or removes **one-time** components only; recurring components change only through a structure (§6.4). An adjustment names an earlier POSTED sheet (`adjustsSheetId`, S8). Allowances and deductions are recomputed from the components, and net = gross + allowances − deductions. **Net < 0 is refused** with a field error ("Deductions cannot exceed gross pay plus allowances"; B4 / M7, DB `ssl_formula` as backstop). Audit `UPDATE` with before / after. |
| `recalculateSheet(sheetId, confirm)` | DRAFT only. Without `confirm` it returns the diff: lines added, lines removed (with any one-time components that would go), gross / recurring changes, stale lines. With `confirm` it applies them: refreshes gross and recurring components, keeps one-time components on kept lines, and sets `calculatedById`. It records the recalculator with `dms_record_salary_editor` (OD-2). Audit `RECALCULATE`. |
| `submitSheet(sheetId)` | DRAFT only. App pre-checks give readable messages: a line with pay exists (all-zero refused, OD-4); no stale line; and the OD-3 completeness check (every eligible employee with a structure is on the sheet). Then, in the same transaction: record the submitter as editor (OD-2); `requestApprovalIn(tx, …, { type: SALARY_SHEET, entity: "SalarySheet", entityId, reason: "Salary sheet SAL-… — Mon YYYY", payload: { sheetNo, month, employees } })`; the sheet becomes SUBMITTED with `approvalId`. Audit `SUBMIT`. |
| `decideSalarySheet(actor, approvalId, decision, note)` | §6.2. |
| `reverseSheet(sheetId, reason)`, `decideSheetReversal(…)` | §8. |
| `listSheets`, `getSheet`, `salaryApprovals` | `salary:VIEW`. |

### 5.2 API (`/api/v1`, `handler()`, Zod `strictObject`, CSRF; SR self-service refused by default)

| Endpoint | Method | Permission |
|---|---|---|
| `/salary-structures?employeeId=` | GET | `salary:VIEW` |
| `/salary-structures` | POST | `salary:CREATE` |
| `/salary-structures/{id}` | PATCH | `salary:CREATE` |
| `/salary-sheets` | GET | `salary:VIEW` |
| `/salary-sheets` | POST `{month}` | `salary:CREATE` |
| `/salary-sheets/{id}` | GET | `salary:VIEW` |
| `/salary-sheets/{id}/lines/{lineId}` | PATCH | `salary:CREATE` |
| `/salary-sheets/{id}/recalculate` | POST `{confirm}` | `salary:CREATE` |
| `/salary-sheets/{id}/submit` | POST | `salary:CREATE` |
| `/salary-sheets/{id}/reverse` | POST `{reason}` | `salary:APPROVE` |
| `/salary/approvals` | GET | `salary:VIEW` |
| `/approvals/{id}/decision` (existing) | POST | `approvals:APPROVE` (route, unchanged) + `salary:APPROVE` via `canDecide` |

Error responses carry no amounts or employee names. Every `DMS_*` code maps through `toAppError`. The `DMS_SALARY_*` mappings are added to the handler's existing map as dedicated patterns, without touching the shared pattern (its trailing-backtick defect stays reported, not changed).

### 5.3 Pages (purple / white)
- **`/salary`:** sheets by month — number, status, employees, total net — plus "Generate sheet".
- **`/salary/[id]`:**
  - lines and components; the "Not included — no salary structure" list; makers (creator, editors, submitter); request history (every request for the sheet with its decision).
  - Actions:
    - Edit, Recalculate (with diff preview) and Submit (`salary:CREATE`, DRAFT);
    - **Approve** (`salary:APPROVE`): hidden for makers and own-line users; disabled until the next month's 1st with "Can be approved from DD-MM-YYYY" (P7);
    - Reject (note required);
    - **Reverse sheet** (`salary:APPROVE`, POSTED): direct at or below the threshold, "Request reversal" above it; hidden on the direct path for the original poster (P1).
  - No P3 hiding is needed in 6c (no payment can exist before 6d); the database guard stays.
- **`/salary/structures`:** history per employee and "New structure". For a Q2 employee the button is replaced by "Enter the exit date on the profile first".
- **`/salary/approvals`:** `SALARY_SHEET` and `SALARY_SHEET_REVERSAL` requests. Approve is hidden where §6.2 refuses.
- **`/staff/[id]`:** salary tab (`salary:VIEW`, server-rendered only for permitted users) showing structures and sheet lines.
- Every page uses `pageAccess("salary")`. URLs work; menus are hidden until Step 9.

---

## 6. Transaction and state-machine specification

### 6.1 States (P4)
```
DRAFT ──submit──▶ SUBMITTED ──approve (= post, one tx)──▶ POSTED ──reversal document──▶ REVERSED
  ▲                   │
  └─────reject────────┘   (the rejected request stays REJECTED; the sheet's approvalId / submittedById are cleared)
```
- There is no stored `APPROVED` status. "Approved" (S7) means `approvedById` / `approvedAt` written inside the posting transaction.
- A REVERSED sheet never changes, and a new sheet may then be generated for the month (S8).
- **No "withdraw" action is offered.** It is not in the approved transitions. A submitter who wants changes asks an approver to reject.

### 6.2 Approve = post (`decideSalarySheet`, one `withTx`)

**Lock order:** request, then sheet (same as `decideStatement`). Steps, all in one transaction:
1. `setSalaryActor`. Then `decideApprovalIn` locks the request `FOR UPDATE` and checks it:
   - status PENDING;
   - decider ≠ requester;
   - `canDecide(actor, SALARY_SHEET)`, i.e. `approvals:APPROVE` + `salary:APPROVE` (= `dms_may_decide`, 6a parity);
   - note required on rejection.
2. Lock the sheet `FOR UPDATE`. It must be SUBMITTED with `sheet.approvalId === request.id`; otherwise "SAL-… is not waiting for this approval". An old rejected request can never approve a new submission: it is not PENDING, its id ≠ the sheet's current `approvalId`, and the database guard requires the same `approvalId`.
3. **Reject:**
   - the sheet → DRAFT (`approvalId`, `submittedById` cleared);
   - audit `REJECT` with the request id and note.
   - Done; the request stays REJECTED for history.
4. **Approve** — app pre-checks, each mirroring a database rule:
   - S7: the decider is not the creator, the last calculator, the submitter or any recorded editor (the editors include past submitters and recalculators under OD-2);
   - S10b: the decider's `users.employeeId` is not on any line;
   - P7: Dhaka today > `periodEnd`. Message: "Salary for {Mon YYYY} can be approved from {DD-MM-YYYY}." The database uses its own clock as the authority.
5. `postJournal(tx, { date: periodEnd, source: "SALARY", sourceId: sheet.id, userId: actor, approvalRequestId, narration: "Salary sheet SAL-… — Mon YYYY", lines })`:
   - lines: for each line with net > 0, Dr `SALARIES_EXPENSE` net and Cr `PAYROLL_PAYABLE` net, both with `employeeId`;
   - net-0 lines post nothing;
   - the engine checks balance, the **period lock** and the closed-year refusal.
6. The sheet → POSTED with `approvedById = actor` and `journalEntryId`. The DB stamps `approvedAt` / `postedAt`.
7. Audit `APPROVE` (by `decideApprovalIn`) and `POST` (sheet number, entry number, request id, employee count — no per-employee amounts).
8. Commit. The deferred checks run here (journal = lines, not stale, P4 decision pairing, 2410 rules); any failure rolls back everything.

**On any failure** (maker, own line, before the 1st, locked period, closed year, stale structure or dates, a concurrent decision):
- nothing from the transaction remains: no decision, no journal, no status change, no audit entry from it;
- the sheet stays SUBMITTED and the request PENDING.
- **[APPROVED, parent plan §10.2]** Afterwards, one `APPROVE_REFUSED` audit entry is written **in its own transaction**: actor, sheet number and refusal code; no amounts. It records the refused attempt and is not part of the rolled-back approval.

**Concurrency:** two approvers at once — the second waits on the request lock, then sees it is not PENDING. The unique `journalEntryId` / `approvalId` on sheets and `jes_salary_document` are the backstops against a second journal.

### 6.3 Parity (§4.5.1)
- `SALARY_SHEET` and `SALARY_SHEET_REVERSAL` use only the type-level rule on both sides (6a, already tested).
- The sheet-specific approval rules (S7, S10b, P7) are enforced by the **sheet guard**, not by `dms_may_decide`. The app mirrors them in step 4 above.
- 6c adds a test that each refusal happens in both the app and direct SQL.
- OD-1 extends S10b to sheet reversals: the new record rule exists in both an app helper and the additive trigger of §4, with a record-level parity test.

### 6.4 Generation, editing and submission

| Concern | Mechanism |
|---|---|
| One sheet per month | Advisory lock per month + the partial unique index (6a). |
| Concurrent generate | The second waits on the lock and gets CONFLICT. Test with two parallel calls. |
| Concurrent edits | Sheet `FOR UPDATE` + version check → CONFLICT "The sheet changed; reload". |
| Duplicate submit / network retry | Idempotency key replays the first response; otherwise the sheet is no longer DRAFT → rule "already submitted". `approval_one_pending` is the backstop. |
| Structure change after generation | The line becomes stale. Submit is refused with `DMS_SALARY_STALE` ("recalculate"). Once a sheet is SUBMITTED or POSTED, its structures are locked (6a). |
| Employee dates change after submission | Approval fails with `DMS_SALARY_STALE`. The sheet stays SUBMITTED; reject, recalculate, resubmit. |
| Failed transaction | Editors, lines, the request and audit entries roll back together. No partial maker evidence remains. |

### 6.5 Maker evidence after rejection and resubmission
- **Permanent records:**
  - `createdById` (fixed);
  - `salary_sheet_editors` (never deleted);
  - every past request (`approval_requests` with `entity = SalarySheet`, `entityId`, `requestedById`, decision);
  - audit `SUBMIT` / `REJECT`.
- **Overwritten on the sheet row:** `submittedById` (cleared on rejection) and `calculatedById` (each recalculation).
- Without OD-2, the 6a guard sees only the *current* submitter and calculator. A user who submitted a rejected version and never edited could then approve the resubmission. OD-2 closes this with no migration.

---

## 7. Permission and privacy specification

| Control | Layer |
|---|---|
| Every salary route and page needs `salary:*`; SR self-service is denied by default | `handler`, `pageAccess`, services |
| Structures, sheets and lines readable only with `salary:VIEW` | Services (no salary query runs without it); API tests as Manager, Sales Manager, Data Entry, SR, and a custom role without `salary:VIEW` |
| **General approvals lists exclude salary requests.** Today `GET /api/v1/approvals` (`approvals:VIEW`: Manager and Sales Manager hold it) and `/stock/approvals` call `listApprovals` with no entity filter, so they would list salary requests. 6c adds a default exclusion of `SalarySheet` / `SalarySheetReversal` (and, from 6d, `SalaryPayment`) to `listApprovals`; only the salary inbox asks for them | Service (shared module, additive), API tests |
| **Salary notifications only to salary approvers.** Today `requestApprovalIn` notifies every `approvals:APPROVE` holder (Manager included). 6c passes a salary target: active users holding `salary:APPROVE` + `approvals:APPROVE`, plus Super Admin as today. The decision notification goes to the requester as today (a `salary:CREATE` user) | Service, tests |
| Request reason / payload / notification text: sheet number, month and employee count only — no amounts or names | Service, tests that search the stored text |
| Audit payloads of salary entities: kept to what parent plan §10.2 lists. The audit viewer masking is in 6e (see OD-5) | Service |
| Errors carry no amounts or names | `toAppError`, tests |
| Deciding a salary request without `salary:APPROVE`: 403 with the generic message | `canDecide`, DB trigger |
| S13: employees read with explicit `select` only; the 6a source-scan test keeps guarding the new files | Code, existing test |
| No payment, payslip, export, print or masking feature appears early | §1.2 |

**Threat model and residual risk (stated plainly):**
- The database cannot authenticate a person. `dms.actor`, `createdById`, `calculatedById`, `submittedById` and `approvedById` are values the **application** asserts for the authenticated session.
- The guards protect against application bugs, a wrong code path and ordinary direct SQL. They check that the named user has the permission and is not a maker.
- They do **not** protect against someone who holds the application's database credentials and write key. That person can name any user.
- This is the existing Phase 4 limitation, kept open for Phase 6. 6c claims no more than this.

---

## 8. Whole-sheet reversal specification (S8, P1, P3, C2, O1)

| Rule | App | Database (6a) |
|---|---|---|
| Only POSTED; at most one reversal per sheet | Sheet `FOR UPDATE`, status check | Status check, unique `sheetId` |
| P3 / C2: refused if any payment was **ever** recorded on the sheet, even one later reversed | Pre-check with the message "This sheet has had a payment, so it cannot be reversed as a whole. Correct it with an adjustment in a later month." | `DMS_SALARY_SHEET_PAID` |
| `salary:APPROVE`; reason required (trimmed, non-empty) | `handler` + validation | Guard + `ssr_reason` |
| Threshold `posting.journalApprovalThreshold` on the sheet journal's total debit; at or equal → direct; > (strictly) → request | Same helper as `accounting/reversals.ts` | `dms_approval_threshold()` |
| Direct path: never by the original poster (`approvedById`) | Pre-check; the button is hidden | Guard |
| Request path: `SALARY_SHEET_REVERSAL` whose `entityId` is the sheet id (as the DB guard's `dms_approval_ok(…, ARRAY[sheet id])` requires; entity name `SalarySheetReversal`), requester ≠ approver, approver holds `salary:APPROVE`; **O1: the original poster may approve another user's request** | `requestApprovalIn` (private target, §7); `decideSheetReversal` posts the reversal in the decision's transaction (Step 3R pattern) | `approval_not_self`, `dms_may_decide`, `dms_approval_ok`, unique `approvalId` |
| Date: D8 — the original date (`periodEnd`) if its period is open, else today in the open period, resolved at posting | `reversalDate()` | Engine period lock |
| Mirror journal by `reverseJournal`; the original sheet, its lines and the original journal lines are never changed (the engine marks the original entry REVERSED as for every reversal) | Engine | `jes_salary_document`: no raw reversal |
| The sheet becomes REVERSED in the same transaction; a new sheet may then be generated for the month, and P7 applies again | Service | `dms_check_salary_sheet_reversal`, partial unique index |
| Audit `REVERSE`, `REVERSE_REQUESTED`, `REVERSE_REJECTED`, `REVERSE_REFUSED` with `after.authorization` (actor, time, threshold in force, `salary:APPROVE` held, Super Admin) — no amounts beyond the document total | Service | Write-key-protected audit |
| A pending reversal request followed by a payment (6d) | At approval the P3 guard refuses, everything rolls back, and the request stays PENDING to be rejected | Guard |
| S10b for reversals (**OD-1, owner approved**): a user linked to an employee with a line on the sheet may neither reverse it directly nor approve its reversal request | Pre-check; buttons hidden; record-level helper used by `decideSheetReversal` and the inbox | Additive triggers of §4 (6a not replaced) |

---

## 9. Test matrix

Layers:
- **U** = unit (pure functions, injected clock);
- **S** = service integration (real PostgreSQL, isolated test DB);
- **A** = API via `call()`;
- **D** = direct SQL against the guard;
- **V** = `db:verify`.

Data is synthetic only. Two vitest processes never run at once. The development database is never used.

**The DB clock is real.** The P7 boundary is tested in two ways:
- U and D tests call `dms_salary_month_closed(periodEnd, today)` with fixed dates (last day → false, next 1st → true);
- S tests use a closed month (Nov 2026 → allowed) and the current month (Dec 2026 → refused).

**Payments for the P3 tests** come from the 6a test fixture (DB-level payment and payment reversal with valid journals), because payment services arrive in 6d.

| # | Area | Test | Expected | Layer |
|---|---|---|---|---|
| 1 | Eligibility | Joined on the month's last day; left on its first day; left the day before the month; joined the day after | Included, included, excluded, excluded | U, S, D |
| 2 | Join / exit month | A joining-month or leaving-month employee | Full gross, no proration | S |
| 3 | Legacy inactive (Q2) | A legacy row from `employee_p2_legacy_inactive` | No structure possible (S, A, D); listed under "Not included — no salary structure"; after an exit date is entered, structure allowed and dates apply; no exit date ever inferred | S, A, D |
| 4 | P2 not re-implemented | The 6b suites | Unchanged and green | regression |
| 5 | Missing structure | Eligible without a structure | In the "Not included — no salary structure" list, no line; a direct line insert is refused | S, D |
| 6 | Effective date | Structures from Jan and Mar; sheet for Feb / Mar | Feb uses Jan, Mar uses Mar; a non-first-day `effectiveFrom` is refused (A, D) | U, S, A, D |
| 7 | Snapshot | Edit a structure after the sheet is POSTED | Refused (locked); the posted line's gross and components unchanged; a structure from a later month allowed | S, D |
| 8 | Snapshot (draft) | Edit a structure while a DRAFT uses it | Submit refused `DMS_SALARY_STALE`; recalculate updates it and keeps one-time components | S |
| 9 | Calculation | Gross + allowances − deductions with several components; amounts with 3 decimals | Exact decimals; 3 decimals → field error (no rounding) | U, A |
| 10 | Negative net | Deductions > gross + allowances | Field error; direct SQL refused by `ssl_formula` | A, D |
| 11 | Zero net | One net-0 line among paid lines | Posts with no journal lines for it; an all-zero sheet is refused at submit (OD-4) | S, D |
| 12 | Concurrent generation | Two parallel `POST /salary-sheets` for one month | Exactly one sheet; the other CONFLICT | S |
| 13 | Makers | Creator, an editor, the submitter, a recalculator who changed nothing (OD-2), a past submitter of a rejected version (OD-2) | Each refused as approver in the app and in direct SQL | S, D |
| 14 | Actor context | A line write without `dms.actor`, or with a user lacking `salary:CREATE` | Refused | D |
| 15 | Rollback | A forced failure after line writes (e.g. a stale structure at commit) | No editor, line, request or audit row remains | S |
| 16 | Duplicate submission | Same idempotency key twice; a second key after success | Same response; rule "already submitted"; exactly one PENDING request | A |
| 17 | Request integrity | Reason / payload / notifications of a submitted sheet | Only sheet number, month, employee count; no amounts or names | S |
| 18 | Rejection and resubmission | Reject with a note → DRAFT; resubmit | The old request stays REJECTED; a new request is created; the sheet holds the new id; deciding the old id is refused | S, D |
| 19 | Privacy | Manager and Sales Manager call `GET /api/v1/approvals`, open `/stock/approvals`, read their notifications, call `POST /approvals/{salaryReq}/decision` | No salary request listed; no salary notification; the decision call gets 403 | A |
| 20 | Privacy | Every salary endpoint as Manager, Sales Manager, Data Entry, SR, a custom role without `salary:VIEW` | 403 | A |
| 21 | Dhaka date | App helper at 23:59 and 00:00 Asia/Dhaka (17:59 / 18:00 UTC) on the last day / the 1st | Refused / allowed | U |
| 22 | P7 | Approve the current month (real clock) | `DMS_SALARY_MONTH_OPEN` message with the date; nothing recorded; SUBMITTED + PENDING | S, D |
| 23 | Journal | Approve a closed month | Dr 6100 / Cr 2410 per line with net > 0, employee on every line, dated `periodEnd`, source SALARY, approval id linked | S |
| 24 | Period lock | Lock the month, then approve | Fails; no journal, decision or status change; one `APPROVE_REFUSED` entry; after unlock, approval posts | S |
| 25 | Closed year | A sheet whose `periodEnd` is in a closed FY | Refused; stays SUBMITTED | S |
| 26 | S10b | An approver linked to an employee on the sheet | Refused in the app and in SQL | S, D |
| 27 | Atomic posting | Forged `UPDATE … SET status='POSTED'` without a journal or request; an approval without posting | Refused (guard / P4 commit check) | D |
| 28 | Duplicate journal | Two concurrent approvals; replaying a decision | One journal; the second refused | S |
| 29 | P4 | Any row with `status = 'APPROVED'` | Impossible: enum has no such value | D |
| 30 | Reversal, direct | Total ≤ threshold, by a non-poster with a reason | Mirror journal (D8 date), sheet REVERSED, new sheet allowed for the month | S |
| 31 | Reversal boundary | Total = threshold → direct; threshold + ৳0.01 → request required | As stated | U, S |
| 32 | Reversal, original poster | Direct by `approvedById` | Refused (app and DB) | S, D |
| 33 | Reversal, request | Above threshold: request → approved by another user → posted in the same transaction; requester = approver refused | As stated | S, D |
| 34 | O1 | The original poster approves another user's reversal request | Allowed (app and DB) | S, D |
| 35 | P3 | A sheet with a payment; with a payment later reversed (6a fixture) | Whole-sheet reversal refused with the P3 message | S, D |
| 36 | Duplicate reversal | Two concurrent reversals; a second reversal row by SQL | One succeeds; the other is refused | S, D |
| 37 | Reversal reason / permission | Empty reason; no `salary:APPROVE` | Field error / 403 | A |
| 38 | Reversal, period lock | The D8 date falls in a locked period | Posted on today's open date (D8); if no open date, refused and nothing changes | S |
| 39 | Direct SQL | UPDATE / DELETE / TRUNCATE on sheets, lines, components, editors, structures, reversals; changes to a POSTED line | Refused | D |
| 40 | S13 | New salary files in the source scan; legacy values set on an employee | Not read; not in any response or log | S |
| 41 | `db:verify` | After a full workflow | All checks pass (48 with the OD-1 check) | V |
| 42 | Regression | Full `npx vitest run`, Phase 1–4 and Step 1–6b suites, typecheck, lint, build | All green; no test weakened or skipped | all |
| 43 | Parity | Every 6c refusal (S7, S10b, P7, reversal rules) | Same result from the app and direct SQL | S, D |
| 44 | OD-1 / OD-3 | Own-line user reverses directly or approves the reversal request; a sheet missing an eligible employee with a structure is submitted | OD-1: refused in the app, in direct SQL and reported by `db:verify`; OD-3: submit refused (app) | S, D, V |
| 45 | OD-6 | Employee with no join date; reactivated employee whose exit date is before the month | Shown under "Not included — check join / exit date"; no line; eligibility unchanged | S |

---

## 10. Risks and open owner decisions

### 10.1 Owner decisions — OWNER APPROVED (20-12-2026)

The owner accepted every recommendation below on 20-12-2026. For OD-5 that is the first option (approved order kept; the window is a documented limitation of the draft branch), not the alternative. For OD-6 the label "Not included — check join / exit date" is approved.

| # | Question | Why it was open | Decision (owner approved 20-12-2026: the recommendation) |
|---|---|---|---|
| **OD-1** | Does **S10b apply to whole-sheet reversal**? Two parts: may a user whose linked employee has a line on the sheet (a) reverse it directly, and (b) approve its `SALARY_SHEET_REVERSAL` request? | S10b covers approving a sheet and paying oneself. Q3 covers payment reversals only. Parent plan §4.5.1 says for sheet reversals: "no such rule was decided". 6a does not enforce it. O1 lets the original poster approve; nothing says whether an own-line user may. | Extend S10b to both (a) and (b), in the app and in the additive migration of §4. It is consistent with Q3 and does not narrow O1 for anyone without an own line. |
| **OD-2** | After rejection and resubmission, are **past submitters** makers? And is a user who **recalculated** without changing a line a maker? | S7 names "the submitter" and "every user who edited the sheet while it was a draft". The sheet row keeps only the current submitter and calculator. | Yes to both: record them with 6a's `dms_record_salary_editor` (no migration). |
| **OD-3** | May an eligible employee who has a structure be **left off** a sheet, by removing the line? | S5 defines eligibility. No document says whether a maker may omit an eligible employee. 6a checks only the lines present. | No omission: generate and recalculate always include them, there is no "remove line", and submit refuses a missing one. Application-only enforcement; no database check (§4). |
| **OD-4** | **Zero-net policy:** a net-0 line is allowed and posts nothing; an **all-zero sheet is refused at submission**. | Parent plan §5.2 marks the all-zero refusal [RECOMMENDED] only. 6a's database already enforces it. | Confirm as written. |
| **OD-5** | The **6c → 6e window.** Once 6c posts salary journals, Manager and Sales Manager (`accounting:VIEW` / `reports:VIEW` / `audit:VIEW`) could see per-line 6100 / 2410 amounts and salary audit payloads until 6e adds the masking. Employee names are not shown in today's ledgers, but per-employee amounts and entry links are. | S11 / C4 forbid this exposure. S15 put masking in 6e. | Keep the approved order. Treat the window as a documented limitation of the draft branch: PR #4 stays Draft, menus stay hidden, nothing is deployed, and no real data is used before 6e. Alternative: move the audit-viewer masking and the salary journal-detail refusal into 6c. |
| **OD-6** | Employees **excluded by dates** are silently absent. This covers a missing join date (SR-created employees may have none) and a reactivated employee who keeps an old exit date (6b limitation). Should the sheet show them in a second informational list, e.g. "Not included — check join / exit date"? | S5 names only "Not included — no salary structure". | Add the informational list (display only; eligibility unchanged). It needs the owner's approval of the new label. |

**Nothing is open now.** Every other point in this plan applies an approved decision or a [RECOMMENDED] technique.

### 10.2 Risks

| Risk | Level | Mitigation |
|---|---|---|
| Salary requests or notifications leak through the shared approvals module | High | §7 exclusion and targeting, plus tests 17, 19, 20 |
| The 6c → 6e visibility window | Medium | OD-5 (approved): PR #4 Draft, menus hidden, no deployment and no real data before 6e; recorded as a known limitation in the 6c report and DEVELOPMENT.md row |
| Application-asserted actor identity | Medium (existing) | §7 threat model; Phase 6 |
| A structure used by a REVERSED sheet becomes editable again (6a locks only SUBMITTED / POSTED). The reversed sheet's own snapshot stays intact; only its `structureId` link may then show newer values | Low | Intended: it allows fixing the structure and regenerating after a reversal. Documented; history comes from the line snapshot |
| A SUBMITTED sheet that can never post (locked period, closed year, stale dates) | Low | Approvers reject it back to draft; "Can be approved from" and the refusal messages explain why |
| A DB transaction that starts just before Dhaka midnight uses `now()` from its start | Low | Conservative: it refuses until the next transaction |
| Shared module changes affect other inboxes | Low | Additive only; the existing approvals suites must pass unchanged |

---

## 11. Declarations

- **Step 6a and Step 6b are complete and unchanged.**
  - Their migrations (`20261220000800`, `20261220000900`, `20261220001000`), functions, triggers, services, pages and tests are not modified by this plan.
  - The database addition for OD-1 (§4) is a new forward-only migration that replaces nothing.
- **Step 6c is not implemented.** This document is a plan only. No code, migration, schema, seed, test, fixture, API, UI, permission or business logic was changed. No commit or push was made, and PR #4 was not touched.
- Approved decisions are applied as written. Where they do not settle a point, it is listed in §10.1 instead of being decided here.

*End of Step 6c plan. OD-1 – OD-6 owner approved as recommended (20-12-2026). Awaiting the owner's separate, explicit authorization to implement Step 6c.*

---

## 12. Implementation and final audit record (added 21-12-2026)

This section records what was built and what the final audit found. It does not change any decision above; where the implementation differs from a technical expectation of this plan, the difference is stated here.

### 12.1 Implementation

Committed in `727be62` (CI: both jobs succeeded). Migration `20261220001100_phase5_salary_sheet_rules` (§4, additive). Services, API (§5.2), pages (§5.3), the Approvals routing and privacy rules (§7), and the tests of §9.

### 12.2 Differences from the plan's technical expectations

| Item | Plan | As built | Why it is equivalent |
|---|---|---|---|
| `db:verify` count (§3, test 41) | 47 → 48 with a new OD-1 check | **Still 47.** The OD-1 rule was merged into the existing check "Salary sheet reversals …" (it now also names a reversal created by, or a reversal request approved by, a user whose linked employee has a line on the sheet), and the protection check now requires both 1100 triggers. | Same coverage, no duplicate check: a test writes an own-line reversal (OD-1 (a)) and an own-line approval (OD-1 (b)) in direct SQL past the triggers and the merged check reports each. |
| `GET /api/v1/salary/employees` | Not in §5.2 | Added in `727be62` as a picker, used by no page; **removed in the audit** (12.3 #4) | The pages build their pickers on the server; nothing in §5 needs it. |

### 12.3 Final audit (21-12-2026): defects found and corrected

| # | Defect | Cause | Correction | Regression test |
|---|---|---|---|---|
| 1 | OD-1 applied too widely: a user whose own salary is on a sheet could not **ask** for its reversal above the threshold (refused in the service, button hidden). OD-1 forbids only (a) the direct reversal and (b) approving the request. | The own-line check ran before the threshold branch. | The check runs only on the direct path; the page offers "Request reversal" to such a user above the threshold and never a direct reversal. The database triggers were already correct (they check the reversal writer and the request's decider only). | "OD-1 does not stop an own-line user from asking…" |
| 2 | OD-3 not re-checked at approval: an employee who became eligible with a structure **after** submission (their structures are not locked by 6a) could be left off a posted sheet. The same for a changed date making a line stale. | The approval checked makers, own line and P7 only; 6a's commit check covers stale lines, not missing employees. | `approvalBlockers` also compares the sheet with the month as it is now (`SHEET_STALE` / `SHEET_INCOMPLETE`, refusal leaves SUBMITTED + PENDING, audited `APPROVE_REFUSED`); the pages show it as the reason the Approve button is disabled. This enforces approved rules (OD-3, plan §6.5 "on any failure … stale structure or dates"); no new rule. | "OD-3 at approval…" |
| 3 | The edit version (`calculatedAt`) did not change when the **same** user recalculated, so a form opened before the recalculation could still save. | The recalculation updated only `calculatedById`; with the same user the row did not change and 6a's guard returns early, so its `calculatedAt := clock_timestamp()` never ran. | The recalculation also sets `calculatedAt` (the database then sets its own clock). | "recalculation removes a line…" (also covers the untested "removed" branch and the editor record) |
| 4 | `GET /api/v1/salary/employees` returned join and exit dates the form never used, accepted an unused `adjustableBefore`, and no page called it. | Built as a picker the pages did not end up needing. | Endpoint removed (not in §5.2, not used by the approved UI); the picker passed by the pages to the client is now id, code, name, status and the Q2 flag only; the structures list returns id, code and name of the employee only. | "the structure picker and the structures API return only…" (authorized 200 with the exact keys; unauthorized 403; the 403 matrix of every salary endpoint) |

### 12.4 Missing tests added

- **Period lock lifecycle:** submit; lock through the month end with the existing `lockPeriod`; approval refused (`locked through 31-03-2026`), sheet SUBMITTED, request PENDING, no journal, one `APPROVE_REFUSED`; the database refuses a raw salary journal in the locked period (`DMS_PERIOD_LOCKED`) and a hand-made POSTED; unlock through the existing workflow (Admin asks, another Admin / Super Admin approves); approval then posts exactly one journal dated the month end; two retries change nothing.
- **Closed financial year:** a test-only year closed through the existing workflow (lock to the end, close request, independent approval); approval refused, nothing recorded (journal and reversal counts unchanged, no `POST` audit, one `APPROVE_REFUSED`); the database refuses a raw journal there. **Reopening a closed year is not supported** (Phase 4: `DMS_FY_CLOSED_FINAL`; the unlock request is refused "closed and can never be reopened"). The supported way on is to reject the sheet back to draft (§10.2); this is tested.
- **S13:** the stored evidence key is exactly `salary:APPROVE` with the right values and no employee field. The 6a source-scan test is unchanged since `5acb43f`; 6c builds the key from the permission module's name only so the scan's heuristic for the employee `salary` field does not match a permission key (the scan still runs over every 6c file).

### 12.5 Observations outside 6c (reported, not changed)

- A **SUBMITTED salary sheet does not block** locking or closing its period (`dms_fy_blockers`, Phase 4, lists no salary documents). This matches §10.2 (approvers reject a sheet that can no longer post); adding salary sheets to the blockers would be a new rule for the owner.
- **Phase 4:** closing a year that has no income, expense or drawings writes no closing entry, but `db:verify`'s closed-year check expects exactly one approved closing entry, so it then reports that year. Found while writing the closed-year test (the test gives its year a posted salary month). Not changed: Phase 4 code, outside 6c.

- **E2E test date (Phase 3, test-only):** `tests/e2e/phase3.spec.ts` filled a fixed delivery date 20-12-2026; from 21-12-2026 the app correctly refused it ("Delivery cannot be before the order date") and the following login test hit the rate limit. The test now uses tomorrow's Dhaka date; no application change.

### 12.6 Verification (21-12-2026)

Unit + integration **678 / 678** (62 files; 673 before the audit + 5 new 6c tests), E2E **54 / 54**, typecheck, lint and build clean, `db:verify` **47 / 47** (fresh install, upgrade and the E2E database), migrations **35** in order with the existing unchanged, clean install (deploy, status, schema diff empty, seed twice) and upgrade (every migration before 1100 on a seeded database, then 1100: row counts unchanged, both triggers added, schema equal to the clean install) on scratch databases since dropped, `npm audit` 0 vulnerabilities, secret scan of the diff clean. `db:verify` reports each of the 47 checks as passed, including no. 45 (sheet reversals, with OD-1) and no. 47 (salary protection, with both 1100 triggers).

### 12.7 OD-5 — deployment restriction (mandatory)

Until Step 6e is implemented and approved, salary amounts appear in the general journal, ledgers, statements and the audit log to anyone who can read those. Therefore, **until Step 6e is complete**: no real salary data may be entered in any production or shared database; no salary operation (structures, sheets, approvals, reversals) may be performed in production; and no salary menu may be shown to production users (there is none: menus stay hidden). This branch must not be deployed to production. This is a release blocker, not an option.

*Step 6c implemented, audited and owner approved (21-12-2026). Step 6d not started.*

