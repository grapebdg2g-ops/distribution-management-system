# Phase 5 Step 6e — Salary masking, salary reports, exports, payslip, audit-viewer masking: plan

> **Status:** PLAN — written 22-12-2026. Owner decisions OD-11 – OD-14 **OWNER APPROVED** as recommended (22-12-2026, §10, "Accept recommendations"). Implementation **authorized** 22-12-2026 ("Approve and implement") and **implemented** the same day (§13, `b42dc62`, `784cf9e`); **OWNER APPROVED 22-12-2026** ("Approve Step 6e"). Branch `phase-5` at `061204e` when written.
>
> **Steps 6a–6d are complete, approved and unchanged** (6d and its race fix approved 21 / 22-12-2026). This plan builds on their database objects and services and modifies none of their rules.
>
> **Parent plan:** `docs/PHASE5_STEP6_PLAN.md` (§4.6, §7.1, §8.3, §9, §10.2, §10.4, §14 row 6e). Tags: **[S·] [P·] [Q·] [C·]** = owner approved; **[RECOMMENDED]** = a technical way of carrying out an approved rule, adding no business rule; **[OWNER DECISION OD-·]** = §10 (approved 22-12-2026). 6e numbering continues at OD-11.

---

## 1. Scope

**In scope (parent plan §14, row 6e):**
1. **Masking and per-date / per-account aggregation** of salary journal lines in every existing read path and export, for every user without `salary:VIEW` (S11, P6, C4).
2. **Salary reports** with screen view and CSV, including **payroll vs non-payroll 6100** (S12, C5) (parent §9.1).
3. **Export audit** for every new CSV (parent §9.2).
4. **Payslip** — browser-printable view, `salary:VIEW` only (S14); the monthly sheet's print layout (`salary:PRINT`).
5. **Audit-viewer masking** of salary entries (parent §8.3, §10.2).
6. **The Q4 residual-risk test and documentation** (parent §10.4).

**Out of scope:** PDF payslips (Step 8, S14); E2E, security scan, final docs and the PR progress row (Step 6f); the sidebar's visibility of Phase 5 menus (`DELIVERED_PHASE` stays 4, see OD-14).

## 2. What already exists (unchanged)

| Object | Use in 6e |
|---|---|
| `dms_is_salary_entry(entry)` (6a migration `20261220000900`, STABLE) | **The classification of parent §4.6** — source `SALARY` / `SALARY_PAYMENT`, or a `REVERSAL` of one. Every masked query calls this one function, so the database, `db:verify` and the application share one rule. |
| `salary:VIEW / EXPORT / PRINT` (6a seed) | Unmasked reads; CSV; print layouts. Only Super Admin, Admin and Accountant hold them (B2, P5-Q19). No grant changes. |
| `csvResponse` (UTF-8 BOM, formula-injection-safe cells) | Every new CSV. |
| `(print)` route group, `print-controls.tsx` | Payslip and sheet print views (same pattern as the sales receipt). |
| 6c / 6d salary services (`sheets.ts`, `payments.ts`, `lineSettlement`, `paidByLine`) | The reports reuse their derivations; nothing is stored (D14). |

**No migration is planned.** The classification function exists; masking stores nothing (parent §4.6). If implementation finds a missing database rule, work stops and the owner is asked first (forward-only, additive).

## 3. Inventory of existing read paths (inspected 22-12-2026)

Who can reach them today without `salary:VIEW`: **Manager** (`accounting:VIEW`, `reports:ALL`, `audit:VIEW`), **Sales Manager** (`reports:ALL` only), and any custom role.

| # | Read path | Salary data today | 6e treatment |
|---|---|---|---|
| R1 | **General Ledger** — `generalLedger()` → `GET /api/v1/accounting/reports/general-ledger` (JSON, CSV), page `/accounting/statements/general-ledger` | Every salary line: entry number, narration (`Salary sheet SS… — Mon YYYY`, `Salary payment SLP… — Mon YYYY (ref …)`), memo, per-line amount; for 6100 / 2410 **one line per employee** | **Mask + aggregate** (§4.2) |
| R2 | **Cashbook** — `cashbook()` (= General Ledger of a money account), JSON, CSV, page | Every salary payment and payment reversal on the account, per payment | **Mask + aggregate** (§4.2) — P6 |
| R3 | **Dashboard → Recent transactions** — `recentTransactions()` → `GET /api/v1/dashboard`, home page | Salary journal entries with entry number, narration and total | **Collapse** (§4.3) |
| R4 | **Audit log viewer** — `listAuditLogs()` → `GET /api/v1/audit-logs`, page `/settings/audit-logs` | `before` / `after` of every salary audit entry (amounts, sheet / payment numbers, employee ids, reasons, overdraw details) | **Mask** (§4.4) |
| R5 | Trial Balance, Profit & Loss, Balance Sheet, Cash & Bank Position, Chart of Accounts, Money Accounts, Year-end close preview, dashboard cash / balance widgets, overdraw error balances | Account **totals** only | **Unchanged** (S11 allows aggregate totals) |
| R6 | Cash Flow | Salary payments counted, as one aggregate per period under *Unclassified — 2410 Salaries Payable (Payroll)* | **Totals unchanged; classification: OD-11** |
| R7 | Voucher / Expense / Income registers, customer / supplier / SR ledgers, sales registers | No salary journals (2410 is refused there; non-payroll 6100 via *Employee Salaries* is shown as today, S12) | **Unchanged** |
| R8 | General approvals lists, notifications | Already exclude / limit salary requests (6c, 6d) | **Unchanged** |
| R9 | A journal detail page opened by URL | **None exists** (no generic journal page or API) | Nothing to refuse; a test pins that no such route exists |
| R10 | Backups (`settings` → backup) | Whole database, as for every table | **Unchanged** (parent §10.3: a backup is not a report) |

## 4. Masking design **[S11, P6, C4; parent §8.3]**

### 4.1 One server-side layer
- New module `src/server/modules/salary/masking.ts`:
  - `seesSalary(auth)` = `can(auth, "salary", "VIEW")` — masking follows the permission, never role names, so custom roles are masked too (parent §7.1).
  - `SALARY_RESTRICTED = "Salary — restricted"`.
  - SQL helpers built on `dms_is_salary_entry(e."id")`.
- The services that build R1–R4 receive the viewer (`auth`) and mask **before** data leaves the service; the page, the JSON API and the CSV writer all receive the same, already masked rows. Nothing is masked in the browser or by CSS.
- Users **with** `salary:VIEW` see R1–R4 exactly as today (Phase 4 behaviour unchanged), plus links from salary entries to `/salary/[id]` and `/salary/payments/[id]` **[RECOMMENDED]**.

### 4.2 General Ledger and Cashbook (R1, R2)
For a masked viewer, all salary lines of **one account on one date** become **one row**:
- date; entry `—`; narration `Salary — restricted`; party empty; **debit total** and **credit total** of those lines; no memo, no link, no source id.
- non-salary lines are shown as today, including non-payroll 6100 lines (S12).
- **Opening, closing, period debit / credit totals are exactly the unmasked figures.** Running balances are exact at each row; the aggregated row is placed where the day's first salary line was, so within that day the order of rows may differ from the unmasked view, and each day's closing balance is the same.
- The same rule for 6100, 2410 and every money account (parent §8.3).
- CSV: the same rows (`reportCsv` takes the masked result). The existing `EXPORT` audit of the report stays.

### 4.3 Dashboard recent transactions (R3)
- For a masked viewer, salary entries in the list are collapsed: one row per **date and source** — narration `Salary — restricted`, the group's total, no entry number, no link (parent §8.3, *Journal list / day book*).
- The list still shows the 8 most recent rows after collapsing.

### 4.4 Audit-log viewer (R4) **[parent §8.3, §10.2 — RECOMMENDED]**
An entry is a **salary entry** when its entity is one of `SalarySheet`, `SalarySheetReversal`, `SalaryStructure`, `SalaryPayment`, `SalaryReport` (new, §6), or it is a `JournalEntry` entry about a salary journal (`dms_is_salary_entry(entityId)`; e.g. the `REVERSE` written by `reverseJournal`).
For a masked viewer such an entry shows **time, user, action and entity type only**; `before`, `after` and `entityId` are replaced by `Salary — restricted`. The IP column stays.
- Search, filters and paging work as today; the row count is unchanged (masking hides content, not the existence of an action).
- The JSON API returns the same masked rows.

### 4.5 Accepted residual risk **[Q4; parent §10.4]**
When one account and date hold a single salary payment (or reversal), the aggregated row equals that payment. Identity and document data stay hidden. Documented in DATABASE.md §12 and DEVELOPMENT.md, and tested by name (§8, T7).

## 5. Reports and exports **[S12, C5, S14; parent §9]**

New page `/salary/reports` (tabs), services in `src/server/modules/salary/reports.ts`, one query per report shared by screen, CSV and print. View: `salary:VIEW`. CSV: `salary:EXPORT`. SR self-service refused. A request covers at most **24 months** **[RECOMMENDED, parent §9.1]**. Totals are computed, never stored.

| # | Report | Filters | Content |
|---|---|---|---|
| SR1 | **Salary payable (unpaid)** | as at date (default today); employee; month range | One row per employee and month: net, paid, reversed, unpaid, counting payments and reversals dated on or before the date. **Total unpaid = the 2410 balance at that date**, shown as a reconciliation line. |
| SR2 | **Payment history** | date range; employee; money account | Payments and payment reversals (number, date, employee, month, account, amount, reference, recorder / reverser, reversal number). |
| SR3 | **Employee salary history** | employee (required); month range | Per month: sheet, status, gross, allowances, deductions, net, paid, reversed, unpaid; structure changes in the range. |
| SR4 | **Allowances and deductions** | month range; employee; type | By component name and employee: recurring / one-time, amount, note; an adjustment shows the sheet it corrects. Posted sheets only. |
| SR5 | **6100 payroll vs non-payroll** [S12, C5] | month range | Per month: payroll 6100 (salary sheets and their reversals), non-payroll 6100 by source and document (expenses incl. *Employee Salaries*, vouchers, opening balances, other), year-end close; **total = the 6100 ledger movement** for the month, shown as a check. |
| SR6 | **Employee list** (parent §9.1) | status, kind | Profile fields incl. department and exit date — **no `nid` / `salary`** (S13). On `/staff`, permission `staff:VIEW` + `staff:EXPORT` (no salary data). |

**Print layouts** **[S14; parent §9.1]**:
- **Payslip** `/salary/payslips/[lineId]` (route group `(print)`) (`salary:VIEW`): business name; employee code, name, designation, department; month; sheet number; gross, each allowance and deduction, net; payments and reversals; paid and unpaid as at today. Scope: OD-12.
- **Monthly salary sheet** `/salary/[id]/print` (route group `(print)`, as `/sales/[id]/receipt`) (`salary:PRINT`): lines, components, totals, makers / approver, the *Not included* lists.
- Buttons on `/salary/[id]`, `/salary/payments/[id]` and `/staff/[id]`, shown only with the permission.

**Export audit** **[parent §9.2]**: every new CSV writes `EXPORT` (entity `SalaryReport`, entity id = the report key) with user, time, filters and row count; no exported data is stored. Audit entries of `SalaryReport` are masked like other salary entries (§4.4).

## 6. API (`/api/v1`, `handler()`, Zod `strictObject`, SR self-service refused)

| Route | Permission | Notes |
|---|---|---|
| `GET /salary/reports/[report]` (`format=json\|csv`) | `salary:VIEW` (+ `salary:EXPORT` for CSV) | SR1–SR5 |
| `GET /employees/export` | `staff:EXPORT` | SR6 |
| `GET /salary/payslips/[lineId]` | `salary:VIEW` | Payslip data (the print page uses the service directly) |
| Existing `GET /accounting/reports/[report]`, `GET /dashboard`, `GET /audit-logs` | unchanged | Return masked data for masked viewers |

## 7. Security and privacy
- Masking is in the service layer for page, JSON and CSV alike (C4); tests call the API and CSV endpoints directly.
- Masked rows never contain an employee name, employee id, sheet / payment / reversal number, memo, reference, link, or a per-employee / per-payment amount (except Q4).
- Salary reports and payslips: `salary:*` only; Manager, Sales Manager, Data Entry and SR are refused (403); SR self-service refused by default.
- S13: no new query reads `employees.nid` / `employees.salary`; the 6a source scan keeps running.
- No permission, role, grant, setting or configuration change. No real data; synthetic tests only.

## 8. Tests (`tests/integration/phase5-salary-masking.test.ts`, `phase5-salary-reports.test.ts`)

| # | Test |
|---|---|
| T1 | Classification parity: the masking layer and `dms_is_salary_entry` agree for sheets, payments, both reversal kinds and every non-salary source. |
| T2 | **General Ledger** of a money account, 6100 and 2410 as **Manager** and as a **custom role** (`accounting:VIEW` + `reports:VIEW`, no `salary`), JSON **and** CSV: no employee name / id, sheet / payment numbers, references or memos; one `Salary — restricted` row per date and account; its debit / credit = the unmasked sums; opening, closing and totals = unmasked; non-payroll 6100 lines unchanged. |
| T3 | Same reports as Accountant / Admin: identical to today (Phase 4 shape) plus salary links. |
| T4 | Sales Manager: General Ledger / Cashbook still refused (unchanged); TB, P&L, BS, Cash Position: totals equal the salary-view figures. |
| T5 | Dashboard API as Manager: salary entries collapsed; no entry numbers; totals right. |
| T6 | Audit-logs API as Manager: every salary entry (sheet, structure, payment, reversals, approvals on salary entities, `JournalEntry REVERSE` of a salary journal, `SalaryReport EXPORT`) shows only time / user / action / entity; non-salary entries unchanged; as Admin unmasked. |
| T7 | **"accepted residual risk Q4"**: a date / account with one salary payment gives one aggregated row equal to it, with no identity or document data; a date with several payments shows only their total. |
| T8 | SR1: unpaid per line and the total = 2410 balance at several dates (before / after payments and reversals). SR5: payroll + non-payroll + year-end close = the 6100 ledger; an *Employee Salaries* expense appears as non-payroll. SR2–SR4 content. |
| T9 | Permissions: every report, CSV, payslip and print route refuses users without the permission (Manager, Sales Manager, Data Entry, SR self-service, `salary:VIEW` without `EXPORT` for CSV, without `PRINT` for the sheet print). |
| T10 | Export audit: one `EXPORT` per CSV with filters and row count; formula-injection-safe cells; 24-month cap. |
| T11 | Payslip: content, OD-12 scope; no `nid` / `salary`. SR6: no `nid` / `salary` columns or values. |
| T12 | Regression: the existing statements, dashboard and audit tests pass unchanged; S13 source scan passes. |

E2E for masking and reports is Step 6f.

## 9. Implementation order
1. Masking layer + R1 / R2 (statements, reports CSV) + T1–T4, T7.
2. R3 dashboard, R4 audit viewer + T5, T6.
3. Reports SR1–SR6, export audit, API, `/salary/reports` + T8–T10.
4. Payslip and sheet print + T11; full regression; docs (DATABASE.md §12 masking design and Q4, DEVELOPMENT.md); commit, push, CI; stop for owner review (S15).

## 10. Owner decisions — OWNER APPROVED (22-12-2026, as recommended)

| # | Question | Recommendation |
|---|---|---|
| **OD-11** | **Cash Flow classification.** Phase 4's Cash Flow puts salary payments under *Unclassified* as "2410 Salaries Payable (Payroll)" (the payment source is not in its operating list, and 2410 is a liability). Totals are not a privacy issue (S11). Change it? | **Yes:** classify `SALARY_PAYMENT` and its reversals as **operating, "Salaries paid"**, as for other trading documents. Totals and reconciliation unchanged. Alternative: leave Phase 4 behaviour unchanged. |
| **OD-12** | **Payslip scope.** Which lines get a payslip? | Lines of **POSTED** sheets with net > 0. A reversed sheet's lines get none (the sheet is void; its history stays on the sheet page). Paid / unpaid shown as at today. |
| **OD-13** | **Audit viewer for masked users** (§4.4): also hide `entityId` of salary entries, in addition to `before` / `after`? | **Yes** — the id leads to the record and adds nothing for a user who cannot open it. |
| **OD-14** | **OD-5 deployment restriction** and the salary menu. | Keep the restriction **until Step 6f is approved** (6f holds the E2E and the security scan), then lift items 1–3 in the docs. In 6e add a **Salary** item under *Staff* in `src/lib/nav.ts` with module `salary`, phase 5 — it stays hidden while `DELIVERED_PHASE` is 4, as every Phase 5 menu is today. |

## 11. Risks

| Risk | Level | Mitigation |
|---|---|---|
| A read path missed by masking | High | §3 inventory; one shared layer; API / CSV walk as Manager, Sales Manager and a custom role (T2–T6) |
| Aggregation breaks reconciliation | Medium | Opening / closing / totals equal the unmasked figures (T2, T4) |
| Report totals drift from the ledger | Medium | SR1 and SR5 show reconciliation lines; T8 |
| Q4 inference | Low (accepted) | Documented and tested (T7) |
| Performance of `dms_is_salary_entry` per line | Low | Used per entry with an indexed lookup; ranges are capped (five years for statements, 24 months for salary reports) |

## 12. Declarations
- No migration, schema, seed, permission, role, grant or configuration change is planned.
- No owner decision of S1–S15, C1–C7, P1–P7, Q1–Q4 or OD-1–OD-10 is changed.
- No test is disabled, skipped or weakened; existing statement, dashboard and audit tests must pass unchanged for salary-view users.
- PR #4 stays Draft; no merge; no push to `main`. Step 6f is not started without the owner's approval.

## 13. Implementation record (22-12-2026)
Implemented as planned; no migration, schema, seed, permission or grant change; no owner decision changed. Deviations and details, none of which adds a business rule:
- **Print URLs:** the sheet print is `/salary/[id]/print` and the payslip `/salary/payslips/[lineId]` (both in the `(print)` route group); a `(print)/salary/[id]` page would have collided with the dashboard's `/salary/[id]`.
- **Ledger rows:** a restricted row keeps the date and carries `restricted: true`, entry number `""` (shown as `—`), no source id, memo or party; it stands where the day's first salary line stood.
- **SR1 without a month filter** is checked against the 2410 balance (per employee when one is chosen); with a month filter the ledger comparison is left out and the page says so.
- **SR5** groups non-payroll 6100 postings by source (expenses, vouchers, …; their reversals separately) and lists those documents (at most 2,000 rows).
- **SR6** is audited as `EXPORT` on entity `Employee` (entity id `employee-list`); salary report exports on `SalaryReport` (entity id = report key).
- **R9:** a test pins that the only route naming a journal is the opening-balance reversal, which answers *not found* for a salary journal.
- **S13 scan:** a variable named `salary` spread in the dashboard query matched the `.salary` pattern; renamed (`salaryGroups`). The scan rule is unchanged.
- **Tests:** `tests/integration/phase5-salary-masking.test.ts` (15: T1–T7, R9), `tests/integration/phase5-salary-reports.test.ts` (21: T8–T11), fixture `tests/salary-6e-fixture.ts`. The sheet print page's `salary:PRINT` check is enforced in the page; its browser test is Step 6f E2E.

