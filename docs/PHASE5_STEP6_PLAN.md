# Phase 5 Step 6 — Staff and Salary: implementation plan

> **Status:** PLANNING ONLY. Revision 4, 18-12-2026. Branch `phase-5` at `b7ae72a` (equal to `origin/phase-5`); this file is not committed.
>
> **Owner decisions:**
> - The 17 Step 6 decisions S1–S15 (S1-dept, S2, S3, S4, S5, S5-pay, S6, S7, S8, S9, S10, S10b, S11, S12, S13, S14, S15) and constraints C1–C7 are **OWNER APPROVED** (18-12-2026). They are kept unchanged in §3.2 and §3.3.
> - The follow-up points P1–P7 are **OWNER APPROVED** (18-12-2026, §3.4). P6 was revised by the owner: cash / bank salary payments are aggregated per date and account.
> - The remaining points Q1–Q4 are **OWNER APPROVED** (18-12-2026, §3.5).
> - Revision 3 applied P1–P7; revision 4 applies Q1–Q4. No point is left for owner decision.
> - Revision 4b (owner-approved Option A, 19-12-2026): the P2 database deactivation rule moves from sub-step 6a to 6b, together with the employee and SR/DSR exit-date input (§4.1, §11, §14, §15.2 item 8). The `exitDate` column and the Q2 structure rule stay in 6a. P2 itself is unchanged.
> - Revision 4a (documentation correction, 18-12-2026): the S13 no-read work moves to sub-step 6a (§10.3); the `canDecide` / `dms_may_decide` parity for the two salary reversal types is specified with its sub-steps and tests (§4.5.1). No owner decision is changed.
>
> **Authorization:** planning and documentation only. No code, migration, schema, seed, test or configuration has been written. Sub-step 6a starts only after the owner's separate, explicit authorization. The owner reviews each sub-step 6a–6f before the next one starts (S15, C7).
>
> **How to read this plan.**
> - **[APPROVED]** — an owner decision made before Step 6 (Phase 5 plan §1, S1 accounts, the 18-12-2026 brief).
> - **[OWNER APPROVED Sx]** — a Step 6 decision (§3.2).
> - **[CONSTRAINT Cx]** — an owner constraint (§3.3).
> - **[OWNER APPROVED Px]** — a follow-up decision (§3.4).
> - **[RECOMMENDED]** — a technical way of carrying out an approved rule; it adds no business rule.
> - **[OWNER APPROVED Qx]** — a final follow-up decision (§3.5).

---

## 1. Scope and objectives

### 1.1 Objectives
1. **Employee profiles.** Create, edit, activate / deactivate, history, optional department. An exit date is required before deactivation (P2). No NID.
2. **Salary structures.** Gross salary plus named recurring allowance and deduction components; effective from the first day of a month; history preserved.
3. **Monthly salary sheet.**
   - Net = gross + allowances − deductions, with named recurring and one-time components.
   - Workflow `Draft → Submitted → Approved → Posted`. Approval and posting happen in one transaction, and there is no lasting `APPROVED` status (P4).
   - Approval is possible only from the first day of the following month (P7).
4. **Accounting.** `Dr 6100 / Cr 2410` with the employee on every line, dated the salary month's last calendar day.
5. **Salary payments.** Partial and full; allocated to one sheet line; never above that line's unpaid net.
6. **Corrections.**
   - Next-month one-time adjustments.
   - Whole-sheet reversal documents, only if no payment was ever posted on the sheet (C2, P3), under the S10 rules (P1).
   - Payment reversal documents under S10, P5, Q1 and Q3.
7. **Reports.** Including payroll vs non-payroll 6100 postings, CSV with export audit, and a browser-printable payslip.
8. **Confidentiality.**
   - Salary data is visible only to Admin and Accountant (Super Admin unchanged).
   - For everyone else, employee-wise salary details are masked as `Salary — restricted`.
   - Salary amounts on cash / bank and other ledgers are shown only as **aggregates per date and account** (P6).
   - All of this is enforced in backend queries, API, reports and exports.

### 1.2 In scope
- Employee profiles (`staff`).
- Salary structures, sheets, payments, sheet and payment reversals, salary reports and the payslip (`salary`).
- Masking and aggregation in the existing journal, ledger, statement, report, export and audit-log read paths.
- The exit-date requirement on deactivation, including SR/DSR employees (P2).
- Migrations for 2410, 6100, `employees` and the salary tables, with guards.
- `db:verify` checks; tests; documentation.

### 1.3 Out of scope **[APPROVED]**
- Employee advances and recovery, attendance, tax, provident fund (P5-Q18).
- NID storage; attachments (Phase 6).
- XLSX and server-side PDF, including the payslip PDF (Step 8) **[OWNER APPROVED S14]**.
- Dashboard widgets (Step 9); salary SMS / e-mail.
- Step 7 onwards and Phase 6.

---

## 2. Existing architecture and dependencies (inspected read-only)

### 2.1 Delivered for salary in Step 1 (`dea9414`, `38688cf`)

| Item | State |
|---|---|
| `salary` module: `VIEW`, `CREATE`, `POST`, `APPROVE`, `EXPORT`, `PRINT` (`src/lib/permissions.ts`) | Seeded. Admin and Accountant hold all; Super Admin holds every key; no other role holds any. |
| `JournalSource` `SALARY`, `SALARY_PAYMENT`; `ApprovalType` `SALARY_SHEET` | Present, unused. |
| `canDecide` and `dms_may_decide`: `SALARY_SHEET` → `salary:APPROVE` (+ `approvals:APPROVE`) | Present. |
| Staff menu (`/staff`, hidden until `DELIVERED_PHASE = 5`) | Present, no page. |

### 2.2 Existing objects touched

| Object | Today | Step 6 |
|---|---|---|
| `employees`: `code`, `name`, `designation`, `mobile`, `email`, `address`, `nid`, `joinDate`, `salary`, `status` | Created and kept in step by the SR/DSR module (one employee per rep, code `EMP-…`). No database guard. `journal_entry_lines.employeeId` is `ON DELETE SET NULL`. `sr/service.ts` loads whole employee rows in two internal queries (they read `nid` / `salary` but never return them). | Additive columns, guard, S13 rules (§4.1, §10.3). |
| `users.employeeId` | Links a login to an employee. If the employee is an SR/DSR, the login becomes an SR self-service account. | Used for S10b (own salary). |
| `journal_entry_lines.employeeId` | Unused; copied by `reverseJournal` | The employee reference on every salary line. |
| `expenses.employeeId` | Never written | Unchanged, unused. |
| **2400** Salaries Payable; **6100** Salaries & Wages | Ordinary accounts | 2400 unchanged; 6100 → system account; new **2410**. |
| Expense category **Employee Salaries → 6100** | Phase 4 | **Unchanged** **[OWNER APPROVED S12, CONSTRAINT C5]**. |
| Ledger, statements (incl. cash / bank / mobile accounts), journal views, account statements, report CSVs | `reports:VIEW` (Manager and Sales Manager hold it); `accounting:VIEW` (Manager holds it) | Salary masking and per-date, per-account aggregation in their backend queries and exports **[OWNER APPROVED S11, P6]**. |
| Audit log viewer | `audit:VIEW` (Manager holds it) | Salary entries masked **[RECOMMENDED, applies S11]**. |
| General approvals lists and notifications | `approvals:VIEW` (Manager, Sales Manager) | Salary requests excluded (§7.4). |
| Document numbering | `document_sequences.docType` is text | New types need no enum migration. |

### 2.3 Reused mechanisms
- Posting and journals: `postJournal` / `reverseJournal` (balance, period lock, closed-year refusal, gap-free numbering); `assertFundsAvailable` (overdraw policy).
- Transactions and audit: `withTx` (write key); `audit()`.
- Approvals: `requestApprovalIn` / `decideApprovalIn` / `canDecide` ↔ `dms_may_decide`.
- Requests, pages and export: `handler()` with Zod; `pageAccess`; `csvResponse` (injection-safe).
- Patterns from earlier steps:
  - the Step 3R reversal-document pattern (R1): separate document, mirror journal, threshold, original-poster rule, audit evidence (`after.authorization`);
  - the Step 4 commission database pattern: guards, commit checks, "journal recorded by its document", raw-reversal refusal, `dms_no_truncate`;
  - the Step 5 export audit (U3).

---

## 3. Approved decisions

### 3.1 Earlier decisions (preserved verbatim, not reinterpreted) **[APPROVED]**

| Ref | Decision |
|---|---|
| P5-Q8 | "Salary sheet: **always** independent second-person approval … Maker never approves own request. Maker-checker enforced in **database and application**." |
| P5-Q18 | "Employee profile; **no NID stored**; salary sheet with gross salary, allowances and deductions; independent second-person approval; payment through double entry. **Not** in Phase 5: employee advances / recovery, attendance, tax, provident fund." |
| P5-Q19 | "Salary information visible **only to Admin and Accountant** (Super Admin's existing authority unchanged); maker-checker on salary approval; no other role gets salary permission; **Phase 1–4 existing permissions unchanged**; every new permission enforced in backend and API." |
| B2 | "A separate **`salary`** permission is created, granted only to **Admin and Accountant**; Super Admin's existing administrative authority unchanged." |
| B4 | "Net salary = gross salary + allowances − deductions (deductions reduce pay). Journal: `Dr 6100 Salaries & Wages (net) / Cr Salaries Payable (net)`. The existing `employees.nid` column stays but is **not used**." |
| S1 (accounts, Step 1 review) | "The existing **2400 Salaries Payable** stays completely unchanged … A new **2410 Salaries Payable (Payroll)** is created for salary documents only. The existing **6100 Salaries & Wages** becomes a system account with its system key (code, name and balance unchanged). Salary journal: `Dr 6100 / Cr 2410`, with the **employee on every journal line**. Ordinary vouchers, expenses and income may not post to 2410. Implemented in **Step 6**." |
| M7 | "net = gross + allowances − deductions (≥ 0; deductions reduce pay) … draft (`salary:CREATE`) → submit → independent second-person approval (`salary:APPROVE`, maker ≠ checker) → posted … payment: `Dr Salaries Payable (employee) / Cr money account` (`salary:POST`, overdraw policy). One sheet per month; posted sheets immutable; corrections by reversal (Phase 4 D7 policy) or in the next month." Profile: code, name, designation, mobile, e-mail, address, join date, status, link to user / rep; profile without salary fields under `staff`. |
| Plan §10 | `db:verify`: Salaries Payable per employee = Σ posted sheets' net − payments; each line's net = gross + allowances − deductions; journal `Dr 6100 net / Cr Salaries Payable net`; salary sheets in the approval reconciliation. |
| R1 / D2 / E1 / F1 / O1 | Threshold model `posting.journalApprovalThreshold` (≤ direct with reason, never by the original poster; strictly > request, requester ≠ approver); O1: the original poster may approve another user's above-threshold request. |
| Standing | Posted data never edited or deleted; no stored balances; period lock on every posting; forward-only migrations; existing migrations untouched; Phase 1–4 behaviour and permissions unchanged; synthetic data only; public repository. |

The Step 4 (commission) and Step 5 (targets) implementations are not changed by Step 6.

### 3.2 Step 6 owner decisions (18-12-2026)

| # | Decision | Status |
|---|---|---|
| **S1-dept** | **Department** is an optional free-text field, at most 80 characters, not mandatory. | **OWNER APPROVED** |
| **S2** | **Several named allowance and deduction components.** Each component has: Name; Type (Allowance or Deduction); Amount; optional reason / note. Both **recurring** and **one-time** components are supported. | **OWNER APPROVED** |
| **S3** | **Posting date** of the salary journal = the **last calendar day of the salary month**. A sheet may be **created, edited and submitted before the month ends**; **approval and posting may not happen before the month ends**. The journal is created **at approval**. | **OWNER APPROVED** |
| **S4** | **Effective date** of a salary structure: **only the first day of a month**. **No day-based proration.** Joining month and leaving month: **full month's salary**; any adjustment by a **one-time allowance / deduction**. | **OWNER APPROVED** |
| **S5** | **Eligibility** for a month's sheet: `joinDate` ≤ the month's last day, **and** `exitDate` empty or ≥ the month's first day. Leaving month: full salary. Without a salary structure an employee **cannot be included**; such employees are listed separately as **`Not included — no salary structure`**. | **OWNER APPROVED** |
| **S5-pay** | **Partial and full** salary payments are both allowed. | **OWNER APPROVED** |
| **S6** | **Payment allocation:** every payment is allocated to **one employee's sheet line of one specific month**; a payment may not exceed that month's **unpaid net salary**. | **OWNER APPROVED** |
| **S7** | **Workflow** `Draft → Submitted → Approved → Posted`; posting through **independent approval**. **Makers:** the sheet creator; **every user who edited the sheet while it was a draft**; the submitter. **None of them may approve** that sheet. | **OWNER APPROVED** |
| **S8** | **Posted sheet correction**, two kinds: (1) small corrections as a **one-time adjustment in a later month's sheet**; (2) **whole-sheet reversal by a separate reversal document**. **Once any payment has been made, whole-sheet reversal is not allowed**; then the correction is a later-month adjustment. After a sheet has been **successfully reversed in full**, a **new sheet may be created for the same month**. | **OWNER APPROVED** |
| **S9** | **Salary payment reversal:** a posted payment is **never changed or deleted directly**. A **separate payment reversal document** is created; the **original payment and journal stay unchanged**; the reversal has a **mirror journal and audit evidence**. | **OWNER APPROVED** |
| **S10** | **Payment reversal permission and approval:** needs **`salary:APPROVE`**. Threshold = the existing **`posting.journalApprovalThreshold`** setting. **≤ threshold:** direct reversal **with a reason**; the **original poster may not directly reverse their own payment**. **> threshold:** an **approval request** is required; **requester and approver must be different users**; the existing **O1** maker-checker rule applies. | **OWNER APPROVED** |
| **S10b** | **Own salary:** a user may **not approve a salary sheet that contains their own employee record**, and may **not record a salary payment to themselves**. | **OWNER APPROVED** |
| **S11** | **Visibility:** Manager and Sales Manager **may not see employee-wise salary details**. They may see only the **aggregate totals of 6100 and 2410**, e.g. in the Trial Balance, Profit & Loss and Balance Sheet. Employee-wise salary information is **masked** in journal details, ledger details, account statements, reports and CSV exports. Masked value: **`Salary — restricted`**. **Not by frontend / CSS alone: enforced in the backend, API and export / data layer.** | **OWNER APPROVED** |
| **S12** | The existing Phase 4 **`Employee Salaries` expense category keeps its behaviour unchanged**. Non-payroll 6100 postings stay supported. Salary reports show **payroll and non-payroll 6100 postings separately**, so that double recording is visible. | **OWNER APPROVED** |
| **S13** | **Legacy `nid` and `salary` columns** stay in the database but are **not used** by the new application, API or reports: no read or write; **new non-null values forbidden in the database**; the migration may show **only the count** of existing non-null values; existing values are **never shown** in logs, reports or migration output; existing values are **never deleted or cleared**. | **OWNER APPROVED** |
| **S14** | **Payslip:** a **browser-printable payslip view** in Step 6; **PDF in Step 8**; only users with **`salary:VIEW`** may see a payslip. | **OWNER APPROVED** |
| **S15** | **Review:** owner review is **mandatory at the end of every sub-step 6a, 6b, 6c, 6d, 6e and 6f**. Each sub-step's report covers implementation details, migration, tests, security checks and CI status. **No next sub-step without the owner's further approval.** | **OWNER APPROVED** |

### 3.3 Additional implementation constraints (18-12-2026) — OWNER APPROVED

| # | Constraint | Where applied |
|---|---|---|
| **C1** | **No salary expense or payable journal before the salary month has ended.** Salary sheet approval cannot occur before the salary month's final calendar day. | §5.2, §6.5, §4.4 guard, tests |
| **C2** | **Whole-sheet reversal is forbidden once any salary payment exists for the sheet** (fully or partially paid). | §6.6, §4.6 guard, tests |
| **C3** | **Salary payment reversal enforces** the threshold, the original-poster restriction, requester / approver separation and audit evidence. | §6.7, §7, §4.6, tests |
| **C4** | **Manager and Sales Manager salary masking** is enforced in the backend, API, reports and exports — not only in the UI. | §8.3, §10, tests |
| **C5** | The existing **`Employee Salaries` expense category is neither closed nor changed**; payroll and non-payroll 6100 postings are shown separately. | §5.6, §9, tests |
| **C6** | **Legacy `nid` and `salary` values** never appear in migration logs or reports. | §4.1, §11, §10.3, tests |
| **C7** | **Stop for owner review at the end of every sub-step 6a–6f.** | §14 |

### 3.4 Follow-up decisions P1–P7 (18-12-2026)

| # | Decision | Status |
|---|---|---|
| **P1** | **Whole salary sheet reversal:** the same **permission, threshold, reason, original-poster restriction, requester / approver separation and O1** rules as S10 apply. | **OWNER APPROVED** |
| **P2** | **An exit date is mandatory before an employee is made inactive.** No employee may newly be made inactive without an exit date. | **OWNER APPROVED** |
| **P3** | **Once any payment has been posted on a sheet, whole-sheet reversal is not allowed, even if that payment is later reversed.** The correction is made by an adjustment in a later month. | **OWNER APPROVED** |
| **P4** | **Approval and posting happen in one transaction.** On success the status is `POSTED`; on failure the sheet stays `SUBMITTED`. **There is no separate lasting `APPROVED` status.** | **OWNER APPROVED** |
| **P5** | **The user who recorded a salary payment may not reverse that payment, and may not approve its reversal request.** Requester / approver separation stays. | **OWNER APPROVED** |
| **P6** (revised) | A user **without `salary:VIEW`** may **not see individual salary payment amounts or the employee / payee identity in Cash / Bank ledgers**. Salary payments are shown as **`Salary — restricted`, aggregated by date and account**. This keeps reconciliation possible without revealing employee-wise salary. The masking is enforced at **backend / API / report / export** level. | **OWNER APPROVED** |
| **P7** | **Approval / posting is possible only after the salary month has completely ended, from the 1st day of the following month.** The journal date stays **the salary month's last day**. If the period is locked, posting fails and the sheet stays `SUBMITTED`. | **OWNER APPROVED** |

**How P1–P7 fit §3.2 / §3.3 (nothing in §3.2 or §3.3 is changed):**
- **P7 and C1 / S3.** C1 says approval "cannot occur before the salary month's final calendar day". P7 also excludes the final day itself, so P7 is the stricter rule and satisfies C1 and S3. It is implemented as P7.
- **P4 and S7.** S7's `Approved` is the approval decision recorded inside the posting transaction (approver and time); it is not a stored status.
- **P5 and S10 / O1.** S10 applies O1 to payment reversals, but P5 forbids the payment's recorder from approving its reversal request. For salary payment reversals, P5 (the later, specific decision) therefore narrows O1: **the recorder of the payment may not approve its reversal request.** O1 is unchanged for every other document type, including whole-sheet reversals (P1).
- **P6 and S11.** S11's "aggregate totals" for 6100 / 2410 in the Trial Balance, P&L and Balance Sheet stay. P6 adds the per-date, per-account aggregation wherever salary lines appear line by line (§8.3).
- **Section references in §3.3.** The "Where applied" column is kept as approved. In this revision the sheet guard is §4.3 (C1: "§4.4 guard") and the reversal guards are §4.5 (C2 / C3: "§4.6").

### 3.5 Final follow-up decisions Q1–Q4 (18-12-2026)

| # | Decision | Status |
|---|---|---|
| **Q1** | The **payment's recorder may submit** a reversal request for an amount **above the threshold**, but may **not execute or approve** the reversal. An **independent approver** and **requester / approver separation** are mandatory. | **OWNER APPROVED** |
| **Q2** | Employee records that are **already inactive without an exit date stay unchanged**. **No exit date may be inferred or added automatically.** **No new salary structure** may be created for such an employee until an exit date is entered. | **OWNER APPROVED** |
| **Q3** | The **linked login of the employee whose salary it is** may **not reverse** that payment and may **not approve** its reversal request. | **OWNER APPROVED** |
| **Q4** | **Aggregated salary payment rows by date and account are acceptable.** If there is only one payment, the salary can be inferred from the aggregate amount. This is an **accepted residual privacy risk** and must be stated in the **security documentation and the tests**. | **OWNER APPROVED** |

**How Q1–Q4 fit the earlier decisions (nothing in §3.2–§3.4 is changed):**
- **Q1 with P5.** The recorder may *request* an above-threshold reversal, but may never execute a reversal (direct or by posting an approved request) and never approve one. As before, a reversal at or below the threshold is direct only, so the recorder cannot perform it; another user does.
- **Q3 with S10b.** S10b keeps a user away from recording their own payment; Q3 also keeps the payee's login away from reversing it or approving its reversal.
- **Q2 with P2 and S5.** P2 applies to new deactivations; Q2 leaves older inactive rows as they are. Without a structure such an employee cannot be included (S5), so no salary is generated for them until an exit date is entered.

---

## 4. Database design

All new objects come from new forward-only migrations after `20261220000700` (§11). Names are proposals, fixed at implementation and documented in docs/DATABASE.md §12.

### 4.1 `employees` (existing table; additive)

| Change | Basis |
|---|---|
| `department` text, nullable, `CHECK (char_length(department) <= 80)`; trimmed; empty → null | **[OWNER APPROVED S1-dept]** |
| `exitDate` date, nullable, `CHECK ("exitDate" IS NULL OR "joinDate" IS NULL OR "exitDate" >= "joinDate")` | **[OWNER APPROVED S5]** |
| **Deactivation needs an exit date:**<br>• an UPDATE that changes `status` to `INACTIVE` is refused unless `exitDate` is set (`DMS_EMPLOYEE_EXIT_DATE_REQUIRED`);<br>• an INSERT with status `INACTIVE` needs an exit date too;<br>• rows that are already inactive without an exit date are not changed and no exit date is inferred (Q2) | **[OWNER APPROVED P2]** |
| `createdById`, `updatedById` (FK users, nullable for existing rows), `createdAt` / `updatedAt` stamped by the database clock | **[RECOMMENDED]** |
| Guard `dms_guard_employee` (BEFORE INSERT / UPDATE / DELETE):<br>• DELETE refused (`DMS_EMPLOYEE_IMMUTABLE`);<br>• `id` and `code` never change;<br>• INSERT: `nid` and `salary` must be NULL;<br>• UPDATE: `nid` and `salary` unchanged (`IS NOT DISTINCT FROM OLD`), so no new value and no clearing;<br>• the P2 rule above | **[OWNER APPROVED S13, P2, Q2]** — the S13 rules in 6a; the P2 rule in 6b (Option A, a separate forward-only migration) |
| `dms_no_truncate` on `employees` | **[RECOMMENDED]** |

### 4.2 Salary structures **[OWNER APPROVED S2, S4]**

`employee_salary_structures`:
- `id`, `employeeId`, `effectiveFrom` (date, `CHECK (date_trunc('month', "effectiveFrom") = "effectiveFrom")`), `gross` (≥ 0), `note`;
- `createdById`, `createdAt`;
- unique (`employeeId`, `effectiveFrom`).

`employee_salary_structure_components` (the recurring components):
- `id`, `structureId`, `name` (1–80), `type` (`ALLOWANCE` | `DEDUCTION`), `amount` (> 0), `note` (≤ 300).

The structure in force for month M is the latest `effectiveFrom` ≤ M's first day.

**[RECOMMENDED]** rules, enforced by a guard:
- A structure is never changed or deleted once a submitted or posted sheet line used it; a change is a new structure from a later month.
- No structure may be added or changed with `effectiveFrom` ≤ the month of a submitted or posted sheet that includes the employee.
- **[OWNER APPROVED Q2]** No new structure may be created for an employee who is `INACTIVE` without an `exitDate` (`DMS_SALARY_STRUCTURE_EXIT_DATE_REQUIRED`), in the service and in the database.

Component names are free text (S2). There is no component master; the report groups by type and by trimmed, case-insensitive name.

### 4.3 Salary sheets **[OWNER APPROVED S3, S7, S8, P4, P7]**

`salary_sheets`:
- `id`, `sheetNo` (unique; `DOC_TYPES.SALARY_SHEET`, prefix `SAL`), `month` (first day), `periodEnd` (last day = journal date, S3 / P7);
- `status`: **`DRAFT` | `SUBMITTED` | `POSTED` | `REVERSED`** (P4: no stored `APPROVED`);
- `createdById`, `createdAt`, `calculatedById` / `calculatedAt`, `submittedById` / `submittedAt`;
- `approvalId` (unique), `approvedById` / `approvedAt` (the S7 "Approved" step, written in the posting transaction), `postedAt`;
- `journalEntryId` (unique, restrict).

`salary_sheet_editors` (`sheetId`, `userId`, first / last edit time), unique (`sheetId`, `userId`). It records every user who changed the draft (S7). Written by the line / component triggers from the write key's user context, so it cannot be bypassed.

**One sheet per month; a new sheet after a full reversal [APPROVED M7, OWNER APPROVED S8]:**
- A partial unique index on `month` `WHERE status <> 'REVERSED'`.
- An advisory lock per month on "Generate".

**No stored totals:** totals are computed from the lines.

`salary_sheet_lines`:
- `id`, `sheetId`, `employeeId`, `structureId` (NOT NULL, S5);
- `gross`, `allowances`, `deductions`, `net`;
- `CHECK (net = gross + allowances − deductions AND net >= 0 AND gross >= 0 AND allowances >= 0 AND deductions >= 0)` [APPROVED B4 / M7];
- `note`;
- unique (`sheetId`, `employeeId`).

`salary_sheet_line_components` [S2]:
- `id`, `lineId`, `name` (1–80), `type`, `amount` (> 0), `note` (≤ 300);
- `recurring` (bool);
- `adjustsSheetId` (nullable — the earlier posted sheet that an S8 / P3 adjustment corrects);
- commit-time check: per type, the components sum to the line's `allowances` / `deductions`.

**Guards:**
- Lines, components and editors change only while the sheet is `DRAFT`.
- Allowed transitions:
  - `DRAFT → SUBMITTED`;
  - `SUBMITTED → DRAFT` (rejection);
  - **`SUBMITTED → POSTED`** (approval, one transaction, P4);
  - `POSTED → REVERSED` (only by a sheet reversal document).
- **`SUBMITTED → POSTED`** requires all of:
  - an approved `SALARY_SHEET` request whose decider passes `dms_may_decide`;
  - the decider is not the creator, an editor or the submitter (S7);
  - the decider is not linked to an employee on the sheet (S10b);
  - **the current date in Asia/Dhaka (database clock) > `periodEnd`**, i.e. from the next month's 1st (P7; error `DMS_SALARY_MONTH_OPEN`);
  - the journal is dated `periodEnd` and equals the lines;
  - the period lock passes (otherwise the whole transaction rolls back and the sheet stays `SUBMITTED`, P4 / P7).
- No row is ever deleted; `dms_no_truncate` on every table.

### 4.4 Salary payments **[OWNER APPROVED S5-pay, S6, S10b]**

`salary_payments`:
- `id`, `paymentNo` (`SLP`), `date`;
- `sheetLineId` (NOT NULL), `employeeId` (= the line's employee), `moneyAccountId`;
- `amount` (> 0), `reference`, `note`;
- `createdById` (the recorder, P5), `createdAt`;
- `journalEntryId` (unique, restrict).

**Guards:**
- Immutable after insert; never deleted; no truncate.
- The sheet must be `POSTED`; `date` ≥ `periodEnd`.
- Commit-time checks:
  - Σ payments − Σ payment reversals on the line ≤ the line's net;
  - the employee's 2410 balance ≥ 0;
  - the journal is `Dr 2410 / Cr money account`, employee on both lines;
  - the recorder is not linked to the payment's employee (S10b).

### 4.5 Reversal documents **[OWNER APPROVED S8, S9, S10, P1, P3, P5; CONSTRAINTS C2, C3]**

This follows the Step 3R pattern:
- a separate document;
- a mirror journal (source `REVERSAL`, Phase 4 D8 date rule);
- the original document and journal unchanged;
- every attempt audited with `after.authorization` (actor, time, threshold in force, `salary:APPROVE` held, Super Admin).

**`salary_sheet_reversals`** — `id`, `reversalNo` (`SAR`), `sheetId` (unique), `reason` (required), `date`, `approvalId` (nullable), `createdById`, `createdAt`, `journalEntryId` (null for an all-zero sheet).

The guard enforces:
- **P3 / C2:** refused if **any `salary_payments` row has ever existed for any line of the sheet**, whether or not it was later reversed.
- **P1 (= S10):**
  - the actor holds `salary:APPROVE` and gives a reason;
  - the threshold `posting.journalApprovalThreshold` in force is compared with the sheet journal's total debits;
  - **≤ threshold:** a direct reversal, not by the sheet's **original poster** (the approver whose decision posted it, Step 3R precedent);
  - **> threshold:** an approved `SALARY_SHEET_REVERSAL` request, used once, requester ≠ approver, approver holds `salary:APPROVE`;
  - **O1:** the original poster may approve another user's request.
- On success the sheet becomes `REVERSED`, and a new sheet may be generated for the month (S8).

**`salary_payment_reversals`** — `id`, `reversalNo` (`SPR`), `paymentId` (unique), `reason`, `date`, `approvalId` (nullable), `createdById`, `createdAt`, `journalEntryId` (mirror `Dr money account / Cr 2410`, employee on both lines).

The guard enforces:
- **S10:**
  - `salary:APPROVE` and a reason;
  - ≤ threshold: direct;
  - > threshold: an approved `SALARY_PAYMENT_REVERSAL` request, used once, requester ≠ approver, approver holds `salary:APPROVE`.
- **P5:**
  - the payment's recorder (`salary_payments.createdById`) may **never perform the reversal** — direct, or by posting an approved request;
  - the recorder may **never decide its reversal request**;
  - this narrows O1 for salary payment reversals (§3.4).
- **Q1:** the recorder **may submit** an above-threshold reversal request (`requestedById` = the recorder is allowed). Only an independent approver (≠ requester, ≠ recorder) may decide it, and another user (≠ recorder) records the reversal.
- **Q3:** a user whose login is linked (`users.employeeId`) to the payment's employee may **not perform** the reversal and may **not decide** its request.

New `ApprovalType` values `SALARY_SHEET_REVERSAL` and `SALARY_PAYMENT_REVERSAL` come in an enum-only migration first. `canDecide` and `dms_may_decide` are extended identically (§4.5.1):
- both types: `salary:APPROVE` (+ `approvals:APPROVE`);
- payment reversals: additionally, the decider is not the payment's recorder (P5) and not linked to the paid employee (Q3).

#### 4.5.1 `canDecide` / `dms_may_decide` parity **[OWNER APPROVED S10, P1, P5, Q1, Q3]**
The two functions differ in shape today:
- `canDecide(auth, type)` in `src/server/modules/approvals/service.ts` is **type-level only**. It is used by `decideApprovalIn`, the dashboard "for you" count and the imports module.
- `dms_may_decide(p_user, p_type, p_entity, p_entity_id)` also receives the request's entity, so it can apply **record-level** rules (precedent: the `STOCK_ADJUSTMENT` counter rule).

Parity is therefore defined at two levels, with exactly the same rules on each side:

| Level | Rule (both sides) | `SALARY_SHEET_REVERSAL` | `SALARY_PAYMENT_REVERSAL` |
|---|---|---|---|
| Type | decider holds `approvals:APPROVE` **and** `salary:APPROVE` | yes | yes |
| Record | decider ≠ requester | yes — existing `decideApprovalIn` check and the approval trigger's `approval_not_self` (unchanged) | yes — same |
| Record | decider ≠ the payment's recorder (`salary_payments.createdById`) — **P5, Q1** | — (O1 applies: the sheet's original poster **may** approve another user's request, P1) | yes |
| Record | decider is not a user whose `users.employeeId` is the payment's employee — **Q3** | — (no such rule was decided for sheet reversals) | yes |
| Record | the recorder **may be the requester** — **Q1** | — | allowed on both sides (no rule refuses it) |

`dms_may_decide` reads the payment from `p_entity = 'SalaryPayment'`, `p_entity_id` = payment id. A `SALARY_PAYMENT_REVERSAL` request with any other entity is refused (both sides).

**When each side changes (no implementation before authorization):**
- **6a** — in the same commit:
  - `dms_may_decide()` replaced with every rule in the table (existing types unchanged);
  - `canDecide(auth, type)` gains the type-level branch for both new types (`salary:APPROVE`; `approvals:APPROVE` is already its first check);
  - **type-level parity test** (below).
- **6c** — sheet reversal requests are decided through `decideApprovalIn`, which uses the 6a `canDecide`; no record-level helper is needed because no record-level salary rule applies beyond decider ≠ requester.
- **6d** — the app gains the record-level check for payment reversals (one function in the approvals module, e.g. `mayDecideSalaryPaymentReversal(tx, auth, request)`), called by `decideApprovalIn` after `canDecide` and used for the Approve button and the "for you" count; **record-level parity test** (below). No `SALARY_PAYMENT_REVERSAL` request can exist before 6d (requests are created only by the 6d payment-reversal service), so the two sides never disagree on a real request between 6a and 6d; the database already refuses every forbidden decision from 6a.

**Parity tests (named "canDecide parity — salary reversals"):**
- **6a, type level:** for every seeded role, and for custom users with and without `salary:APPROVE` / `approvals:APPROVE`, `canDecide(auth, type)` equals `dms_may_decide(user, type, NULL, NULL)` for `SALARY_SHEET`, `SALARY_SHEET_REVERSAL` and `SALARY_PAYMENT_REVERSAL`; the existing types' results are unchanged.
- **6d, record level:** for a real payment and its above-threshold request, the app result (`canDecide` + record check + decider ≠ requester) equals the database result (`dms_may_decide` + the approval trigger) for each case:
  - an independent approver with the permissions → allowed on both;
  - the requester → refused on both;
  - the payment's recorder, when another user requested → refused on both (P5);
  - the recorder as **requester**, decided by an independent approver → allowed on both (Q1);
  - the paid employee's linked login with `salary:APPROVE` → refused on both (Q3);
  - a user without `salary:APPROVE` → refused on both;
  - a `SALARY_SHEET_REVERSAL` decided by the sheet's original poster for another user's request → allowed on both (O1).
- Each refusal is also attempted by direct SQL on `approval_requests` and must fail there.

### 4.6 Masking data (no new stored data) **[OWNER APPROVED S11, P6]**
Masking stores nothing. Whether a journal line is a **salary line** is derived from its entry:
- source `SALARY` or `SALARY_PAYMENT`; or
- source `REVERSAL` whose `reversalOfId` entry is one of those.

A stable SQL function `dms_is_salary_entry(entry_id)` (or an equivalent shared query fragment) gives this classification, so every read query uses the same rule. **[RECOMMENDED]**

Aggregation is by date and account only. When a date / account group holds a single salary payment, its aggregate equals that payment. This is the **accepted residual privacy risk** of **[OWNER APPROVED Q4]**, documented in §10.4 and covered by tests (§12).

### 4.7 Relationships
```
employees 1─* employee_salary_structures 1─* employee_salary_structure_components
employees 1─* salary_sheet_lines *─1 salary_sheets 1─1 journal_entries (SALARY, dated periodEnd)
salary_sheets 1─* salary_sheet_editors *─1 users
salary_sheet_lines 1─* salary_sheet_line_components
salary_sheet_lines 1─* salary_payments 1─1 journal_entries (SALARY_PAYMENT)
salary_payments 1─0..1 salary_payment_reversals 1─1 journal_entries (REVERSAL)
salary_sheets 1─0..1 salary_sheet_reversals 1─0..1 journal_entries (REVERSAL)
```
All new foreign keys are `ON DELETE RESTRICT`.

---

## 5. Accounting workflow

### 5.1 Accounts **[APPROVED S1 accounts]**
- **6100 Salaries & Wages:** becomes a system account (`SALARIES_EXPENSE`) by migration. Code, name, parent, balance and postings unchanged.
- **2410 Salaries Payable (Payroll):** `PAYROLL_PAYABLE`, created by the seed. If code 2410 is already used, the seed stops with its existing message.
- **2400:** completely unchanged.

### 5.2 Recognition **[OWNER APPROVED S3, S7, P4, P7; CONSTRAINT C1]**

Approval is possible **from the 1st day of the month after the salary month** (P7). In **one transaction** (P4):
1. The request is decided.
2. The approver and approval time are recorded on the sheet (S7's "Approved").
3. The salary journal is posted, dated **the salary month's last calendar day**.
4. The status becomes **`POSTED`**.
5. Audit `APPROVE` and `POST`.

If any step fails — before the next month's 1st, a maker approving, own line, a locked or closed period — **nothing is recorded and the sheet stays `SUBMITTED`** (P4, P7).

Journal (source `SALARY`; narration "Salary sheet SAL-… — Mon YYYY", no names or amounts), for each line with net > 0:

| Account | Debit | Credit | Employee |
|---|---|---|---|
| 6100 Salaries & Wages | net | | the line's employee |
| 2410 Salaries Payable (Payroll) | | net | the line's employee |

- Lines with net 0 post nothing.
- **[RECOMMENDED]** An all-zero sheet is refused at submission.
- **B4 consequence (unchanged):** the expense is the net; deductions are pay reductions only.

### 5.3 Payments **[OWNER APPROVED S5-pay, S6, S10b]**
Source `SALARY_PAYMENT`, dated ≥ the salary month's last day. In practice the payment comes after posting, which is from the next month's 1st:

| Account | Debit | Credit | Employee |
|---|---|---|---|
| 2410 Salaries Payable (Payroll) | amount | | the line's employee |
| money account | | amount | the line's employee |

- Amount > 0 and ≤ the line's unpaid net. Checked under `FOR UPDATE` on the line and again at commit.
- Overdraw policy applies; partial and full payments allowed.
- The recorder is never the paid employee (S10b).
- **[RECOMMENDED]** "Pay sheet" creates one payment per unpaid line in one transaction and skips the acting user's own line with a notice.

### 5.4 Outstanding payable
Never stored. Per line: net − Σ payments + Σ reversed payments. Per employee and in total, it equals 2410 (`db:verify`).

### 5.5 Employee reference **[APPROVED S1 accounts; scope as resolved in §15.2]**
- Every line of every `SALARY`, `SALARY_PAYMENT` and reversal-of-those entry names the employee.
- Every 2410 line names an employee and comes only from those sources (`DMS_ACCOUNT_RESTRICTED`).
- 6100 lines of other sources (the year-end close; non-payroll postings kept by S12) need not name one.

### 5.6 2410 restrictions; non-payroll 6100 **[APPROVED S1 accounts; OWNER APPROVED S12; CONSTRAINT C5]**
- **2410:** `PAYROLL_PAYABLE` added to `NEVER_IN_ACCOUNTING_DOCS` and to `dms_check_accounting_doc_line()` (`CREATE OR REPLACE`, existing body kept). Opening balances and other sources are refused by §5.5.
- **6100:** not restricted. The "Employee Salaries" expense category, vouchers and the year-end close post to it as today.
- **Reports** classify 6100 lines as payroll, non-payroll (by source and document) and year-end close.

### 5.7 Locked periods **[OWNER APPROVED P7]**
- The salary journal is dated the month's last day. If that period is locked or its year closed, approval fails, nothing is recorded and the sheet stays `SUBMITTED`. It can be approved after the period is unlocked through the existing Phase 4 process, or rejected back to draft.
- Payments and reversals are checked by the engine; reversals use the D8 date rule.

### 5.8 Direct-SQL protection **[RECOMMENDED]**
- Each `SALARY` / `SALARY_PAYMENT` entry must be recorded by exactly one document and match it.
- A `REVERSAL` of either is accepted only when recorded by its reversal document; other raw reversals are refused.
- Existing journal protections are unchanged.

---

## 6. Salary calculation rules

### 6.1 Formula **[APPROVED B4, M7]**
`net = gross + allowances − deductions`; every term ≥ 0; net ≥ 0; decimal(18, 2); no proration, so no rounding step (S4).

### 6.2 Structure in force **[OWNER APPROVED S4]**
`effectiveFrom` is always a month's first day; month M uses the latest `effectiveFrom` ≤ M's first day.

### 6.3 Eligibility **[OWNER APPROVED S5, P2]**
Included in month M when:
- `joinDate` ≤ M's last day;
- `exitDate` is empty or ≥ M's first day;
- a structure is in force.

The joining and leaving months are paid in full; adjustments are one-time components. Employees who meet the dates but have no structure are listed under **`Not included — no salary structure`**.

Because of P2, every newly deactivated employee has an exit date, so the date rule ends their inclusion after the leaving month. Employees who were already inactive without an exit date stay unchanged; no exit date is inferred, and no new structure can be created for them until an exit date is entered (**Q2**). Without a structure they are not included (S5).

### 6.4 Building and editing a draft **[RECOMMENDED, within S2 / S3 / S7]**
1. **Generate (month M):** allowed during or after M (S3). One line per included employee: gross and recurring components from the structure.
2. **Edit line:** one-time components (name, type, amount, optional note); a correction of an earlier posted month names that sheet (`adjustsSheetId`).
3. **Recurring components** change only through a new structure from a later month.
4. **Recalculate:** refreshes gross and recurring components and eligibility; keeps one-time components; shows the changes before confirming.
5. Every user who changes the draft is recorded as an editor (S7).
6. **Submit:** allowed before M ends (S3). Refused if any line no longer matches the structures or eligibility.

### 6.5 Approval **[OWNER APPROVED S3, S7, S10b, P4, P7; CONSTRAINT C1]**
Refused while the current Asia/Dhaka date is ≤ M's last day; also refused for any maker, an approver with a line on the sheet, an approver without `salary:APPROVE`, or a locked period. On success: `SUBMITTED → POSTED`; on failure: stays `SUBMITTED`; rejection → `DRAFT`.

### 6.6 Corrections of a posted sheet **[OWNER APPROVED S8, P1, P3; CONSTRAINT C2]**
| Situation | Path |
|---|---|
| Small error | One-time adjustment component on a later month's sheet, naming the corrected sheet. |
| **Any payment was ever posted on the sheet** (partly or fully paid, **even if the payment was later reversed**) | Whole-sheet reversal **refused** (C2, P3). Later-month adjustment only. |
| Whole sheet wrong and **no payment was ever posted on it** | Sheet reversal document under the **S10 rules** (P1): `salary:APPROVE`, reason, threshold on the sheet total; ≤ direct, not by the original poster; > request, requester ≠ approver; O1 applies. The sheet becomes `REVERSED`; a new sheet for the month may follow (P7 still applies). |

### 6.7 Payment reversal **[OWNER APPROVED S9, S10, P5; CONSTRAINT C3]**
- Separate document; the original payment and journal are unchanged; mirror journal `Dr money account / Cr 2410` (employee on both lines). The line's unpaid net rises again.
- `salary:APPROVE` and a reason are always required.
- **≤ threshold:** direct, by a user other than the payment's recorder (P5).
- **> threshold:** a request — **which the recorder may submit** (Q1) — decided by an independent user with `salary:APPROVE`; requester ≠ approver; **the recorder may not approve it or execute it** (P5, Q1).
- **The paid employee's linked login** may neither reverse the payment nor approve its reversal request (Q3).
- Every attempt and outcome is audited — `REVERSE`, `REVERSE_REQUESTED`, `REVERSE_REJECTED`, `REVERSE_REFUSED` — with `after.authorization`.

### 6.8 Worked example (synthetic data)
Month Jan 2027; structures effective 01-01-2027. **Approval possible from 01-02-2027** (P7); journal dated **31-01-2027**.

| Employee | Gross | Components | Allowances | Deductions | Net |
|---|---|---|---|---|---|
| EMP-0001 Test Staff A (joined 20-01-2027) | 20,000.00 | Mobile allowance 1,500.00 (recurring) | 1,500.00 | 0.00 | 21,500.00 |
| EMP-0002 Test Staff B | 15,000.00 | Absence 500.00 (one-time, "2 days") | 0.00 | 500.00 | 14,500.00 |
| EMP-0003 Test Staff C (exit 10-01-2027, made inactive with that exit date) | 12,000.00 | — | 0.00 | 0.00 | 12,000.00 |
| EMP-0004 Test Staff D (no structure) | — | — | — | — | Not included — no salary structure |

- The sheet is submitted on 28-01-2027.
- Approval on 31-01-2027 is refused ("can be approved from 01-02-2027").
- Approval on 01-02-2027 posts: Dr 6100 / Cr 2410 for 21,500.00 (A), 14,500.00 (B), 12,000.00 (C), each with its employee, dated 31-01-2027.
- If January were locked on 01-02-2027, approval would fail and the sheet stays `SUBMITTED`.

**Payments of A's line:**
- User X records 10,000.00 cash on 02-02-2027; user Y records 11,500.00 bank on 05-02-2027 (unpaid 0). A further 0.01 is refused.
- If X's cash payment was wrong, **Y** (not X, P5) reverses it directly with a reason (≤ threshold). Unpaid becomes 10,000.00.
- **The January sheet can never be reversed as a whole now** — not even after that reversal (P3). B's error is corrected on the February sheet.

**What a Manager sees** in the cash ledger for 02-02-2027:
- one row `Salary — restricted`, Cr 10,000.00 (the day's salary payments from that account, aggregated);
- after Y's reversal on its date, one row `Salary — restricted`, Dr 10,000.00 on that date;
- no employee, payment number or per-payment amount.

---

## 7. Approval and permission matrix

### 7.1 Permissions **[APPROVED B2, P5-Q19]**
No new permission key; no change to any existing grant.

| Action | Permission | Super Admin | Admin | Accountant | Manager | Sales Manager | SR | Data Entry |
|---|---|---|---|---|---|---|---|---|
| View employee profiles (no salary data) | `staff:VIEW` | ✓ | ✓ | ✓ | ✓ | — | — | — |
| Create / edit / (de)activate profiles (exit date before deactivation, P2) | `staff:CREATE` / `staff:EDIT` | ✓ | ✓ | — | ✓ | — | — | — |
| Delete an employee | never | — | — | — | — | — | — | — |
| View structures, sheets, payments, reversals, salary reports, 2410 sub-ledger; unmasked journals / ledgers | `salary:VIEW` | ✓ | ✓ | ✓ | — | — | — | — |
| Payslip (browser print) [S14] | `salary:VIEW` | ✓ | ✓ | ✓ | — | — | — | — |
| Structures (none for an inactive employee without exit date, Q2); generate / edit / recalculate / submit | `salary:CREATE` | ✓ | ✓ | ✓ | — | — | — | — |
| Approve (= post, P4) or reject a sheet; never a maker (S7), never with own line (S10b), from the next month's 1st (P7) | `salary:APPROVE` + `approvals:APPROVE` | ✓ | ✓ | ✓ | — | — | — | — |
| Record payments; never to oneself (S10b) | `salary:POST` | ✓ | ✓ | ✓ | — | — | — | — |
| Reverse a payment; decide its request — **never the payment's recorder** (S10, P5) and **never the paid employee's login** (Q3); the recorder may only *request* above the threshold (Q1) | `salary:APPROVE` (+ `approvals:APPROVE` to decide) | ✓ | ✓ | ✓ | — | — | — | — |
| Reverse a whole sheet; decide its request — S10 rules incl. O1 (P1); never after any payment (P3) | `salary:APPROVE` (+ `approvals:APPROVE` to decide) | ✓ | ✓ | ✓ | — | — | — | — |
| CSV export of salary data (audited) | `salary:EXPORT` | ✓ | ✓ | ✓ | — | — | — | — |
| Sheet print layout | `salary:PRINT` | ✓ | ✓ | ✓ | — | — | — | — |
| Trial Balance, P&L, Balance Sheet (6100 / 2410 totals) | existing | ✓ | ✓ | ✓ | ✓ totals | ✓ totals | — | — |
| Ledger / journal / statement / report / CSV lines of salary entries, incl. cash / bank | existing view permission; unmasked only with `salary:VIEW` | unmasked | unmasked | unmasked | **masked, aggregated per date and account** (S11, P6) | **masked, aggregated** | — | — |

- Masking follows `salary:VIEW`, not role names, so custom roles without it are masked too.
- SR self-service accounts are refused on every staff and salary route (default deny).

### 7.2 Sheet maker-checker **[OWNER APPROVED S7]**
- Makers: creator, every draft editor, submitter.
- The checker is none of them, holds `salary:APPROVE` + `approvals:APPROVE`, and is active.
- Enforced in the service and the database.

### 7.3 Own salary **[OWNER APPROVED S10b, Q3]** and recorder rule **[OWNER APPROVED P5, Q1]**
- A user linked (`users.employeeId`) to an employee may not approve a sheet with that employee's line, and may not record a payment to that employee.
- The recorder of a payment may not reverse it or approve its reversal request.
- The recorder may submit an above-threshold reversal request but never execute or approve a reversal (**Q1**).
- The **paid employee's linked login** may not reverse the payment or approve its reversal request (**Q3**).

### 7.4 Salary approvals are private **[RECOMMENDED, applies P5-Q19 / S11]**
- Salary sheet and salary reversal requests appear only in `/salary/approvals` (`salary:VIEW`), never in the general approvals lists.
- Payloads carry the document number, month and employee count only.
- Notifications go only to `salary:APPROVE` holders.

---

## 8. UI and API design

### 8.1 Pages (purple / white; every button works)

| Page | Permission | Content |
|---|---|---|
| `/staff` | `staff:VIEW` | Employee list: code, name, designation, department, mobile, join / exit date, status, linked login, SR/DSR link; search, filters, pagination. No salary data. |
| `/staff/new`, `/staff/[id]` | `staff:CREATE` / `staff:EDIT` / `staff:VIEW` | Profile form: name, designation, department (≤ 80, optional), mobile, e-mail, address, join date, exit date, status, linked login; audit history; no NID field.<br>**Deactivate** opens a dialog that requires the exit date (P2) and a reason.<br>For SR/DSR employees, name, mobile, designation and status are edited on the SR/DSR page (read-only here, with a link). |
| SR/DSR edit (existing, `sr:EDIT`) | `sr:EDIT` | **Changed by P2:** setting a rep inactive now asks for the employee's exit date (§15.2 item 8). |
| `/staff/[id]` salary tab | + `salary:VIEW` | Structures, sheet lines, payments, reversals, unpaid per month; rendered on the server only for permitted users. |
| `/salary` | `salary:VIEW` | Sheets by month: number, status, employees, total net, paid, unpaid; "Generate sheet". |
| `/salary/[id]` | `salary:VIEW` | Lines and components; the "Not included — no salary structure" list; changes vs the previous month; makers.<br>Actions:<br>• Recalculate / Edit / Submit (`salary:CREATE`);<br>• **Approve** (`salary:APPROVE`): hidden for makers and own-line approvers; **disabled until the next month's 1st, with "Can be approved from DD-MM-YYYY"** (P7);<br>• Reject;<br>• Pay / Pay sheet (`salary:POST`);<br>• **Reverse sheet** (`salary:APPROVE`): hidden once any payment was ever posted (P3); direct or request by threshold; hidden on the direct path for the original poster (P1);<br>• Print, Payslip, Export CSV. |
| `/salary/[id]/payslip/[lineId]` | `salary:VIEW` [S14] | Browser-printable payslip; PDF in Step 8. |
| `/salary/structures` | `salary:VIEW` / `salary:CREATE` | History; "New structure" (first-of-month picker, gross, recurring components). For an inactive employee without an exit date the button is replaced by "Enter the exit date on the profile first" (Q2). |
| `/salary/payments` | `salary:VIEW` / `salary:POST` | Register; "Pay salary" (sheet line, account, amount ≤ unpaid, date ≥ month end, reference).<br>**"Reverse"** (`salary:APPROVE`, reason): direct ≤ threshold or request above it. For the **payment's recorder**, only "Request reversal" is shown, and only above the threshold (P5, Q1). Not shown to the **paid employee's login** (Q3). |
| `/salary/approvals` | `salary:VIEW` | Salary sheet and reversal requests; **Approve** not shown to makers, own-line users, the payment's recorder (P5) or the paid employee's login (Q3). |
| `/salary/reports/*` | `salary:VIEW` (+ `salary:EXPORT`) | §9. |

Navigation:
- Under Staff: Employees; Salary sheets, Structures, Payments, Salary approvals, Salary reports.
- Menus appear with `DELIVERED_PHASE = 5` (Step 9); until then the pages are reachable by URL and tested.

### 8.2 API (`/api/v1`; `handler()`, Zod `strictObject`, CSRF, idempotency keys)

| Endpoint | Method | Permission | Notes |
|---|---|---|---|
| `/employees` | GET, POST | `staff:VIEW`, `staff:CREATE` | No `nid` / `salary` in or out (S13); status `INACTIVE` needs `exitDate` (P2). |
| `/employees/{id}` | GET, PATCH | `staff:VIEW`, `staff:EDIT` | Version check; deactivation needs `exitDate` (P2); rep-owned fields refused for rep employees. |
| `/employees/{id}/salary` | GET | `salary:VIEW` | |
| `/sr/{id}` (existing) | PATCH | `sr:EDIT` | Deactivation needs the employee's `exitDate` (P2). |
| `/salary-structures`, `/salary-structures/{id}` | GET, POST, PATCH | `salary:VIEW`, `salary:CREATE` | First-of-month only; refused for an inactive employee without exit date (Q2). |
| `/salary-sheets` | GET, POST `{month}` | `salary:VIEW`, `salary:CREATE` | One active sheet per month. |
| `/salary-sheets/{id}`, `/recalculate`, `/lines/{lineId}`, `/submit` | GET, POST, PATCH | `salary:VIEW`, `salary:CREATE` | Draft-only edits; editors recorded. |
| `/approvals/{id}/decide` (existing) | POST | `salary:APPROVE` for salary types | Sheet: posts in one transaction (P4); refused until the next month's 1st (P7). Payment reversal: refused for the requester, the recorder (P5, Q1) and the payee's login (Q3). |
| `/salary-sheets/{id}/reverse` | POST | `salary:APPROVE` | S10 rules (P1); refused if any payment was ever posted (P3). |
| `/salary-payments`, `/salary-sheets/{id}/pay` | GET, POST | `salary:VIEW`, `salary:POST` | `sheetLineId` required; own line refused / skipped. |
| `/salary-payments/{id}/reverse` | POST | `salary:APPROVE` | S10 + P5 + Q1 + Q3: for the recorder only an above-threshold request is accepted; the payee's login is refused. |
| `/salary/reports/{key}`, `/salary/reports/{key}/export` | GET | `salary:VIEW`, `salary:EXPORT` | Export audited. |

**Error messages:**
- P7: "Salary for {Mon YYYY} can be approved from {DD-MM-YYYY}."
- P2: "Set the exit date before making this employee inactive."
- P3: "This sheet has had a payment, so it cannot be reversed as a whole. Correct it with an adjustment in a later month."
- P5 / Q1: "You recorded this payment, so another user must reverse it." (above the threshold: "You can request the reversal; another user must approve it.")
- Q2: "Enter this employee's exit date before adding a salary structure."
- Q3: "This payment is your own salary, so another user must reverse it."
- `DMS_*` codes map to BUSINESS_RULE / CONFLICT / PERIOD_CLOSED as today.

### 8.3 Masking and aggregation in existing read paths **[OWNER APPROVED S11, P6; CONSTRAINT C4]**

**One shared server function** `maskSalary(auth, rows, shape)` runs in the **query / service layer** of every read path below, before data reaches a page, API response or CSV writer. API and CSV responses never contain unmasked values. A salary line is classified as in §4.6.

| Read path (existing) | For users without `salary:VIEW` |
|---|---|
| Trial Balance, Profit & Loss, Balance Sheet | Unchanged: 6100 and 2410 **aggregate totals** (S11). |
| **Cash / bank / mobile account ledgers and statements** | **[P6]** All salary lines of one money account on one date become **one row**: description `Salary — restricted`, debit total (payment reversals) and credit total (payments). No employee, payee, payment number, memo, document link or per-payment amount. Running balance and totals stay exact, so reconciliation works. |
| **6100 and 2410 ledgers and statements** | **[P6 applied consistently; RECOMMENDED]** Salary lines are aggregated in the same way — one `Salary — restricted` row per account and date with debit and credit totals. Non-payroll 6100 lines show as today (S12). |
| Journal list / day book | Salary entries of one date and source collapse into one row `Salary — restricted` with the day's total; no entry number, link or per-entry amount. |
| Journal detail of a salary entry (opened by URL) | Refused as not found for users without `salary:VIEW`; the entry is only reachable through the aggregated rows. |
| Reports and their CSV exports (Phase 3–4 statements and registers; Step 8 reports later) | The same aggregation, applied in the shared query before formatting. |
| Audit log viewer (`audit:VIEW`) | Entries of salary entities show action, user, time and entity type; `before` / `after` shown as `Salary — restricted` **[RECOMMENDED, applies S11]**. |
| Notifications, approvals lists | §7.4. |

**Accepted residual risk [OWNER APPROVED Q4]:** a date / account row that holds one salary payment shows that payment's amount (identity hidden). See §10.4.

C4 tests call the **API and CSV endpoints directly** as Manager and Sales Manager and assert:
- no employee name, employee id, payment number or per-payment / per-employee amount appears;
- the aggregated rows and running balances equal the unmasked totals per date and account.

---

## 9. Reports and exports

### 9.1 Salary reports (one query layer per report for screen, CSV, print and Step 8 XLSX / PDF)

| Report | Permission | Content |
|---|---|---|
| Employee list | `staff:VIEW` (+ `staff:EXPORT`) | Profile fields incl. department and exit date; no `nid` / `salary`. |
| Employee salary history | `salary:VIEW` | Month, sheet, gross, allowances, deductions, net, paid, reversed, unpaid; structure changes. |
| Monthly salary sheet | `salary:VIEW` / `salary:PRINT` | Lines, components, totals, makers / approver, "Not included" list; print layout. |
| Payslip | `salary:VIEW` [S14] | Browser print view. |
| Salary payable (unpaid) | `salary:VIEW` | Per employee and month (S6): net, paid, reversed, unpaid; total = 2410. |
| Payment history | `salary:VIEW` | Payments and payment reversals, with recorder and reverser. |
| Allowances and deductions | `salary:VIEW` | By component name and employee; recurring / one-time; adjustments with the sheet they correct. |
| **6100 payroll vs non-payroll** [S12, C5] | `salary:VIEW` | Per month: payroll 6100, non-payroll 6100 by source and document, year-end close; total = the 6100 ledger. |

- A request covers at most 24 months **[RECOMMENDED, Step 5 U5 precedent]**.
- Totals are computed, never stored.
- Users without `salary:VIEW` cannot open these reports. In the general reports they see only the aggregates of §8.3.

### 9.2 Export audit **[RECOMMENDED — Step 5 U3 applied]**
- Every CSV export writes `EXPORT` with user, time, report key, filters and row count; no exported data is stored.
- Injection-safe writer; UTF-8 BOM.
- Masked exports (§8.3) are produced from masked queries.
- No export ever contains `nid` / `salary` (S13).

---

## 10. Security and audit requirements

### 10.1 Controls
| Requirement | Enforcement |
|---|---|
| Salary data only with `salary:*` [P5-Q19, B2] | Every service, `handler`, `pageAccess`; role tests |
| Masking and aggregation [S11, P6, C4] | §8.3 in backend queries, API, reports and exports |
| Legacy `nid` / `salary` [S13, C6] | §10.3 |
| Maker-checker [P5-Q8, S7] | Service + database |
| Own salary [S10b] | Service + database |
| Approval timing [P7, C1, S3] | Service + database clock (> `periodEnd`, Asia/Dhaka) |
| One transaction, no lasting `APPROVED` [P4] | Service + database status guard |
| Whole-sheet reversal [P1, P3, C2] | S10 rules; refused once any payment ever existed — service + database |
| Payment reversal [S9, S10, P5, Q1, Q3, C3] | Threshold, reason, `salary:APPROVE`; recorder may only request above the threshold, never executes or approves; payee's login neither reverses nor approves; requester ≠ approver; `canDecide` = `dms_may_decide`; audit evidence |
| Deactivation [P2] and legacy inactive rows [Q2] | Service (employee and SR modules) + database guard; legacy rows untouched; no inferred exit date; structures refused until an exit date is entered |
| Posted immutable, no delete, no truncate | Guards on every new table and on `employees` |
| Journal integrity | §5.5, §5.6, §5.8 |
| Transactions | One `withTx` per action (write key); numbering inside it; idempotency keys |
| Concurrency | • Generate: advisory lock + partial unique index.<br>• Edits: version check.<br>• Submit / approve / reverse: sheet `FOR UPDATE`.<br>• Structures: share lock at submission + guard.<br>• Payments and payment reversals: line `FOR UPDATE` + commit checks.<br>• Sheet reversal vs a concurrent payment: both lock the sheet; the commit check refuses whichever comes second. |
| Personal data | Approved fields only; no employee bank details; synthetic test data; public repository |
| Phase 4 open limits | Unchanged, Phase 6 |

### 10.2 Audit entries
- `CREATE` / `UPDATE` (before / after) for employees (deactivation with exit date and reason), structures, draft lines and components.
- Sheets: `GENERATE`, `RECALCULATE`, `SUBMIT`, `APPROVE`, `REJECT`, `POST`.
- Payments: `PAY`.
- Reversals (sheet and payment): `REVERSE`, `REVERSE_REQUESTED`, `REVERSE_REJECTED`, `REVERSE_REFUSED`, with `after.authorization`.
- Exports: `EXPORT`.
- `APPROVE_REFUSED` for refused approvals: makers, own line, before the next month's 1st, locked period (the refusal is written in its own transaction).
- Salary audit entries are masked for users without `salary:VIEW`; `nid` / `salary` values are never written to audit entries.

### 10.3 Legacy `nid` / `salary` **[OWNER APPROVED S13; CONSTRAINT C6]**
- **No read — done in sub-step 6a:**
  - the two existing whole-row employee loads in `src/server/modules/sr/service.ts` — the SR/DSR update (`include: { employee: true }`) and the login-link change (`include: { employee: { include: { user: true } } }`) — change to **explicit field selections** of only the fields they use (name, mobile, status, the linked user); their results, audit `before` / `after` data and error messages stay exactly as they are;
  - preferably also a Prisma client-level `omit` of `nid` and `salary` on `Employee`, so a future whole-row load cannot read them;
  - from the end of 6a, **no application query reads `employees.nid` or `employees.salary`** (the database migration's count-only pre-check and the guard are not application queries);
  - existing values are **not exposed, logged, cleared or modified**.
- Later sub-steps (6b–6f) add employee queries only with explicit selections; the 6a tests below keep guarding them.
- **No write:** no schema, form or API field; the database guard refuses new values and changes (§4.1).
- **Never shown:**
  - the migration prints counts only;
  - no report, export, API response, log, `db:verify` output or test output contains the values.
- **Never cleared.**
- Backups (`scripts/backup.sh`) contain the whole table, as today; a backup is not a report (noted, unchanged).

### 10.4 Accepted residual privacy risk **[OWNER APPROVED Q4]**
- **What:** for users without `salary:VIEW`, salary payments appear only as `Salary — restricted` rows aggregated by date and account (P6). When a group holds a single salary payment (or a reversal), the aggregate equals that payment's amount. Someone who knows who was paid that day could infer that employee's salary. A one-employee salary sheet has the same effect on 6100 / 2410.
- **Why accepted:** exact daily totals per account are needed for cash / bank reconciliation (P6); hiding them would break the cash book.
- **What stays protected:** employee name and id, payee, payment and sheet numbers, memos, links and the journal detail are never shown.
- **Documentation:** stated in this plan, in the Step 6 security notes in DEVELOPMENT.md (6f) and in docs/DATABASE.md §12 with the masking design.
- **Tests:** a named test ("accepted residual risk Q4") shows that a date with one salary payment produces one aggregated row equal to that payment, with no identity or document data. A date with several payments shows only their total.

---

## 11. Migration strategy (forward-only; the 31 existing migrations untouched)

| Migration (proposed) | Contents |
|---|---|
| `20261220000800_phase5_salary_enums` | Enum values only: `ApprovalType` `SALARY_SHEET_REVERSAL`, `SALARY_PAYMENT_REVERSAL`. |
| `20261220000900_phase5_staff_salary` | 1. **Pre-checks:**<br>• 6100, if present, must be an active non-group EXPENSE leaf without another key, else `DMS_SALARY_MIGRATION` and nothing changed;<br>• `RAISE NOTICE` with **counts only** of non-null legacy `nid` / `salary` values and of inactive employees without an exit date (Q2: counted, left unchanged, no exit date inferred).<br>2. 6100 → system account `SALARIES_EXPENSE` (nothing else changed).<br>3. `employees` columns, checks, guard (S13; the P2 rule follows in 6b, Option A).<br>4. Salary tables, indexes, checks (status set without `APPROVED`, P4).<br>5. Guards and commit checks:<br>• S7, S10b, P7 / C1, P1, P3 / C2, S10 / P5 / C3;<br>• 2410 and salary-line rules;<br>• `dms_check_accounting_doc_line()` with 2410;<br>• Q1 / Q3 payment-reversal rules; Q2 structure rule;<br>• journals recorded by their documents; raw reversals refused;<br>• `dms_may_decide()` replaced (existing types unchanged; new salary reversal types, the P5 and Q3 rules);<br>• `dms_is_salary_entry()` (§4.6).<br>6. `dms_no_truncate` on every new table and on `employees`. |
| `20261220001000_phase5_employee_exit_date` (6b, Option A) | P2: the `employees` guard is replaced to add the exit-date rule for new deactivations and for inactive inserts; existing inactive rows are not changed and no exit date is inferred (Q2). |
| Seed (idempotent, additive) | 2410 (`PAYROLL_PAYABLE`); 6100 key (fresh installs); `DOC_TYPES` SAL, SLP, SAR, SPR. No permission or role change. |

**Verification in 6a:**
- **Clean install:** deploy, schema diff empty, seed ×2, `db:verify`.
- **Upgrade from Step 5 (`48930cb`):**
  - E2E data plus synthetic legacy `nid` / `salary` values and an inactive employee without an exit date;
  - apply the new migrations, seed ×2, `db:verify`;
  - 6100, 2400 and legacy values unchanged; the output is captured and searched to prove that no legacy value is printed.
- **Failure cases:** 2410 code taken (seed stops); 6100 changed into a group or inactive (migration stops).
- The development database is not touched.

---

## 12. Testing strategy

| Kind | Coverage |
|---|---|
| **Unit** | • Net formula and ≥ 0.<br>• Eligibility (S5) at boundaries.<br>• Structure selection (S4).<br>• **Approval date rule (P7):** last day refused, next month's 1st allowed, Asia/Dhaka, injected clock.<br>• Unpaid per line.<br>• Threshold classification (= threshold direct, + ৳0.01 request).<br>• Masking and **per-date / per-account aggregation** (P6).<br>• Payroll / non-payroll classification. |
| **Integration (real PostgreSQL, isolated test DB)** | **Workflow:** generate and submit during the month; approval refused on the last day and before it (service and SQL); approval on the next month's 1st posts `Dr 6100 / Cr 2410` per employee dated the last day; status `SUBMITTED → POSTED`; no row ever holds `APPROVED` (P4).<br><br>**Locked period (P7):** approval fails, status stays `SUBMITTED`, no journal, no approval recorded; after unlock it posts.<br><br>**S7:** creator, an editor, the submitter refused as approver (service and SQL).<br><br>**S10b:** own line refused for the approver; payment to oneself refused.<br><br>**S5 / P2:**<br>• joining and leaving months paid in full; exit before the month excluded;<br>• no structure → "Not included", insert refused;<br>• deactivation without exit date refused — employee page, SR/DSR page, API and direct SQL;<br>• deactivation with an exit date works;<br>• **Q2:** existing inactive rows without exit date unchanged and no exit date inferred (upgrade test); a new structure for such an employee refused (service, API, SQL); allowed once the exit date is entered.<br><br>**S4, S2, S6, S5-pay:** first-of-month only; components sum; partial then full; above unpaid refused; concurrent last-taka payments.<br><br>**S8 / P1 / P3 / C2:**<br>• reversal of a never-paid sheet ≤ threshold by a non-poster with a reason; above threshold only via an approved request, requester ≠ approver; O1 — the original poster may approve another user's request;<br>• refused after a partial payment, after a full payment, and **after a payment that was later reversed**;<br>• new sheet for a reversed month; concurrent reversal and payment.<br><br>**S9 / S10 / P5 / C3:**<br>• direct reversal ≤ threshold by a non-recorder;<br>• refused for the recorder (direct) and for the recorder as approver of a request;<br>• **Q1:** the recorder submits an above-threshold request (accepted); the recorder cannot approve it or record the reversal; an independent approver (≠ requester, ≠ recorder) decides it;<br>• **Q3:** the paid employee's login cannot reverse the payment (direct or by posting a request) or approve its request — service and direct SQL;<br>• refused without a reason or without `salary:APPROVE`;<br>• above threshold via an approved request;<br>• **canDecide parity — salary reversals** (§4.5.1): type level in 6a; record level (P5, Q1, Q3, requester ≠ approver, O1 for sheets) in 6d;<br>• refused attempts audited with evidence; original payment and journal unchanged.<br><br>**Accounts:** 6100 system with code, name and balance unchanged; 2400 unchanged; 2410 refused for vouchers, expenses, income and opening balances; "Employee Salaries" expense still posts to 6100 (S12, C5); year-end close works.<br><br>**S11 / P6 / C4:** as Manager and Sales Manager, through the API and CSV endpoints:<br>• cash / bank ledgers show one `Salary — restricted` row per date and account with exact totals and running balance;<br>• 6100 / 2410 ledgers aggregated the same way;<br>• salary journal detail not found; day book aggregated;<br>• no employee name, id, payment number or individual amount anywhere — except the **accepted residual risk Q4**: a named test shows that a single-payment date / account row equals that payment, with identity and document data hidden;<br>• Trial Balance, P&L and Balance Sheet totals equal the unmasked ones;<br>• audit viewer masked; approvals and notifications clean.<br>As Accountant: unmasked.<br><br>**S13 / C6:** outputs never contain legacy values; guard refuses new, changed and cleared values; migration output shows counts only (captured and searched).<br>**S13 no-read (6a):**<br>• a source scan of `src/` (excluding the generated Prisma client) finds no read of `nid` or the employee `salary` field and no whole-row employee load (`employee: true`, an `include` of `employee` without `select`, or `prisma.employee.find*` without `select`); the `salary` permission-module key is not an employee field and is excluded by name;<br>• with synthetic legacy values set on an employee, the SR/DSR list, detail, update and login-link change return the same results and write the same audit data as before, and nothing returned or logged contains the legacy values;<br>• the legacy values are unchanged after the tests.<br><br>**S14:** payslip only with `salary:VIEW`.<br><br>**Direct SQL:** every new table and `employees` (update / delete / truncate); forged posted sheet or approval; journal not matching its document; raw reversal; 2410 line without employee; a sheet row set to `APPROVED`.<br><br>**Regression:** Steps 4 and 5 suites unchanged; Phase 1–4 suites unchanged; SR/DSR suites pass unchanged after the 6a selection change, and with the P2 exit-date addition in 6b. |
| **E2E (Playwright)** | • Manager creates an employee with a department; deactivation without exit date shows the error.<br>• Accountant adds a structure, generates and submits a past month's sheet.<br>• Admin approves (allowed, month ended).<br>• Payments by one user; reversal by another; the recorder sees only "Request reversal" above the threshold.<br>• Payslip prints.<br>• Manager's cash ledger shows one aggregated `Salary — restricted` row.<br>• Sales Manager and SR cannot open salary pages. |
| **Migration** | §11. |
| **`db:verify` (38 → about 47; final count fixed in 6a)** | 1. 2410 and salary-journal lines name an employee; 2410 only from salary documents.<br>2. Per employee: 2410 = Σ posted net − payments + payment reversals − sheet reversals; ≥ 0.<br>3. Lines: formula and component sums; posted journals equal lines and are dated the month's last day.<br>4. Every posted sheet approved by an approved request, by a non-maker, not linked to an employee on it, **on or after the next month's 1st** (P7); no sheet in a state outside `DRAFT` / `SUBMITTED` / `POSTED` / `REVERSED` (P4).<br>5. Payments: one journal each; on a posted line; dated ≥ month end; paid − reversed ≤ net; not recorded by the payee's own login.<br>6. Payment reversals: threshold path correct; **reverser and approver ≠ recorder** (P5, Q1); **reverser and approver not linked to the paid employee** (Q3); requester ≠ approver; mirror journal; at most one per payment.<br>7. Sheet reversals: threshold path correct with O1 (P1); **no payment ever recorded on the sheet** (P3); mirror journal; at most one active sheet per month.<br>8. Every employee made inactive after the P2 migration (6b) has an exit date (P2); no salary structure created after the migration belongs to an employee who was inactive without an exit date at that time (Q2).<br>9. Protections in place; 6100 and 2410 keys present.<br>Output never prints legacy values. |

Test rules: nothing skipped, disabled or weakened; synthetic data only; no real SMS or e-mail.

---

## 13. Risks and remaining points

### 13.1 Remaining points
None. Q1–Q4, the last open points of revision 3, are **OWNER APPROVED** (§3.5) and applied in this revision. New questions found during implementation will be reported to the owner before they are implemented (S15, C7).

### 13.2 Risks
| Risk | Level | Mitigation |
|---|---|---|
| A read path missed by masking / aggregation (incl. Step 8 reports) | High | One shared masking layer; an endpoint-walk test as Manager and Sales Manager; Step 8 built on the same layer |
| Double recording via the unchanged "Employee Salaries" category | Medium | Payroll vs non-payroll report (S12, C5) |
| Legacy value leakage | Medium | Explicit selections and `omit` in 6a, source scan, guard, output searches (S13, C6) |
| P2 changes the SR/DSR deactivation form | Low | One added required field; SR/DSR suites updated without weakening (§15.2 item 8) |
| **Accepted residual privacy risk (Q4):** a single salary payment on a date / account can be inferred from its aggregate row | Low (accepted) | Identity and document data hidden; documented (§10.4) and tested |
| Salaries approved later because of P7 (1st of next month) and locks | Low | "Can be approved from" shown on the sheet; locked periods leave the sheet `SUBMITTED` |
| 6100 altered in an existing database; 2410 code taken | Low | Migration pre-check; seed stop |
| Personal data in a public repository | Medium | Synthetic data; no NID |
| Phase 4 open security limits | Medium | Unchanged, Phase 6 |

---

## 14. Implementation sequence **[OWNER APPROVED S15; CONSTRAINT C7]**

Each sub-step ends with code, tests and docs; a full regression; a push to `phase-5`; both CI jobs green; and a report on implementation details, migration, tests, security checks and CI status. **Work then stops; the next sub-step starts only with the owner's approval.** PR #4 stays Draft.

| Sub-step | Work |
|---|---|
| **6a** | Enum migration; main migration (pre-checks with counts only; 6100 key; `employees` columns incl. `exitDate` and the S13 guard (the P2 rule is in 6b, Option A); salary tables; guards for S7, S10b, P1, P3, P4, P5, P7, Q1, Q2, Q3; line and source rules; `dms_may_decide` with all §4.5.1 rules; `dms_is_salary_entry`); seed; posting-rule constants; **`canDecide` type-level branch for both salary reversal types and the type-level parity test (§4.5.1)**; **S13 no-read: the two `sr/service.ts` whole-row employee loads changed to explicit selections, `omit` of `nid` / `salary`, the source scan and SR/DSR behaviour tests (§10.3)**; `db:verify` checks; migration and direct-SQL tests. |
| **6b** | P2 database rule (migration `20261220001000`, Option A); the five existing SR/DSR test calls that deactivate or create an inactive rep supply a valid exit date, with their assertions unchanged; the P2 part of `db:verify` check 8. Employee profiles: service, API, pages, department, exit date, deactivation with exit date (P2) on the employee and SR/DSR pages; history; new employee queries use explicit selections only (the S13 no-read rule is in place from 6a). |
| **6c** | Structures (Q2 rule); sheets (generate, edit with editors, recalculate, submit); approval = posting from the next month's 1st (P4, P7, S7, S10b); private approvals; whole-sheet reversal (P1, P3), decided through the 6a `canDecide` (§4.5.1). |
| **6d** | Payments (single, Pay sheet); unpaid; payment reversal (S9, S10, P5, Q1, Q3) with requests and audit evidence; the app's record-level decision check and the record-level parity test (§4.5.1). |
| **6e** | Masking and per-date / per-account aggregation in every existing read path and export (S11, P6, C4); salary reports incl. payroll vs non-payroll 6100 (S12, C5); export audit; payslip (S14); audit-viewer masking; the Q4 residual-risk test and documentation. |
| **6f** | E2E, full regression, security scan, `npm audit`, docs (DEVELOPMENT.md, DATABASE.md §12, WORKFLOWS, PHASE5_PLAN as-built), PR #4 progress row. |

---

## 15. Owner decisions and conflicts

### 15.1 Decisions
- S1–S15 (17) and constraints C1–C7: **OWNER APPROVED**, §3.2 and §3.3 (unchanged in revision 3).
- P1–P7: **OWNER APPROVED**, §3.4.
- Q1–Q4: **OWNER APPROVED**, §3.5.
- Nothing is left open for owner decision.

### 15.2 Conflicts — resolution

| # | Conflict | Resolution |
|---|---|---|
| 1 | "Employee on every journal line" vs year-end close and non-payroll 6100 | Every salary-journal line and every 2410 line name the employee; other 6100 lines need not (S12, C5). **Resolved.** |
| 2 | "Salaries Expense" vs "Salaries & Wages" | Name unchanged (S1 accounts). **Resolved.** |
| 3 | Workflow states | S7 + **P4**: `Draft → Submitted → Approved → Posted`; Approved is recorded inside the posting transaction; stored statuses `DRAFT` / `SUBMITTED` / `POSTED` / `REVERSED`. **Resolved.** |
| 4 | Reversal permission (M7 "Phase 4 D7 policy") | Payments: S10 + **P5**. Whole sheets: **P1** (= S10 incl. O1). **Resolved.** |
| 5 | P5-Q19 vs ledger / report access of Manager and Sales Manager | S11 + **P6**: totals in TB / P&L / BS; per-date, per-account `Salary — restricted` aggregates elsewhere; enforced in backend, API and exports. **Resolved** (residual inference accepted by **Q4**, §10.4). |
| 6 | Fields beyond M7 | Department (S1-dept); exit date (S5) and mandatory before deactivation (**P2**). Legacy inactive rows unchanged, no inferred exit date, no structure until an exit date is entered (**Q2**). **Resolved.** |
| 7 | Migration name in plan §5 | New names after the latest migration. Not a decision. |
| 8 | **P2 vs the approved Step 2 SR/DSR behaviour** | Deactivating an SR/DSR also deactivates its employee, so the SR/DSR edit now requires the employee's exit date. This is an addition required by P2, not a reversal of a Step 2 decision. The P2 database rule, the SR/DSR exit-date input and the five affected test calls all ship in 6b (Option A, owner-approved 19-12-2026). **Resolved.** |
| 9 | **P5 vs S10's "O1 applies"** | For salary payment reversals, P5 bars the recorder from approving (and Q3 bars the payee's login); the recorder may still submit an above-threshold request (Q1). O1 applies otherwise (whole-sheet reversals, all other documents). **Resolved** (the later, specific decisions prevail for their case). |
| 10 | **P7 vs C1 wording** | P7 is stricter (approval from the next month's 1st) and satisfies C1 and S3. **Resolved.** |

No other earlier approved Phase 5 decision is changed. The Phase 1–4 permissions, Step 4 commission, Step 5 targets and the Phase 4 "Employee Salaries" expense category stay as they are.

*End of Step 6 plan (revision 4, with documentation corrections 4a and 4b). All owner decisions are recorded. Awaiting the owner's review and separate, explicit authorization to begin sub-step 6a.*
