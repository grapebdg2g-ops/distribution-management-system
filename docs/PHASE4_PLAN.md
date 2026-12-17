# Phase 4 — Accounting: Final Development Plan

| | |
|---|---|
| Status | **Plan APPROVED by the owner (16-12-2026), including the recommended answers to C1–C6 (§3). IMPLEMENTED on branch `phase-4`, Steps 0–11 (16-12-2026); awaiting the owner's final review in draft PR #3, not merged.** As-built notes and deviations: §16 |
| Baseline | `main` @ `7626619` (merge of approved Phase 3 commit `debb4d1`); both CI jobs green |
| Scope | Approved roadmap: **Phase 4 = Accounting** (vouchers, expenses/income, statements, opening balances, period control) |
| Repository | Stays **PUBLIC**. No real customer data, real bank details, passwords, tokens or secrets are ever committed |
| Migrations | Forward-only. No existing migration is renamed, edited or deleted. New migrations sort after `20261218000200_phase3_return_refund_limit` |

Sections 1–15 are the plan as approved and are kept unchanged as the record of what was agreed; what was actually built, and where it differs, is in §16.

Labels:
- **[D#]** — owner decision (final).
- **[M#]** — owner's additional mandatory requirement 1–7.
- **[CONFIRMED]** — already in an approved document or in code on `main`.
- **[TECH]** — technical requirement needed to implement an approved decision; it adds no business rule.
- **[C#]** — interpretation point for owner confirmation (§3). The plan shows my recommendation; nothing marked C# is built until confirmed.

---

## 1. Owner decisions (final, verbatim intent)

| # | Decision |
|---|---|
| D1 | Only JVs **strictly above ৳50,000** need independent second-person approval; ≤ ৳50,000 may be posted directly by an authorized user |
| D2 | One `lockedThrough` date per financial year; no monthly flags |
| D3 | CoA create/edit via `accounting:EDIT`; no maker-checker for creation or deactivation; deactivation requires zero balance; posted accounts cannot be deleted; system account code, type, parent and systemKey protected; no change that alters historical accounting meaning |
| D4 | Keep 1110 Cash unchanged; petty cash is a separate sibling leaf (e.g. 1115 Petty Cash); no conversion of 1110, no migration of historical postings |
| D5 | No extra approval for ordinary expenses/income; require `accounting:CREATE` and `accounting:POST` |
| D6 | No new accounting permissions for Data Entry Operator or Manager; existing grants preserved |
| D7 | Phase 4 accounting-document reversals **strictly above ৳50,000** need independent second-person approval; ≤ ৳50,000 by an `accounting:APPROVE` user with mandatory reason; Phase 1–3 sales, purchase, collection and supplier-payment reversal rules unchanged; maker cannot approve own reversal |
| D8 | Reversal uses the original document date if its period is open, otherwise the current date in the open period |
| D9 | Only Journal Vouchers may touch Customer (AR) or Supplier (AP) control accounts, with mandatory customerId/supplierId; RV/PV must not modify AR/AP |
| D10 | Refuse SR Receivable and Commission Payable postings through Phase 4 vouchers (Phase 5) |
| D11 | EX for Expense, IN for Income; keep RV/PV/CV/JV |
| D12 | Other opening balances (fixed assets, loans, capital, advances, others) via **approved** JVs against 3900 Opening Balance Equity; after verification transfer the remaining 3900 balance to Capital; opening stock corrections only through stock adjustments |
| D13 | Lock: `accounting:APPROVE` users. Unlock: Admin/Super Admin only, with independent approval from another Admin/Super Admin. Year-end close: same. A closed FY never reopens. Maker ≠ checker. Admin/Super Admin restriction enforced in API **and** database/service logic; custom roles cannot bypass it |
| D14 | No FY opening snapshot table; balances derived from journal entries |
| D15 | Close 3200 Drawings to 3100 Capital at year-end |
| D16 | Cash Flow: Operating = income, expenses, AR/AP-related; Investing = fixed assets; Financing = capital, drawings, loans; anything else shown under an explicit **Unclassified** category — never guessed |
| D17 | Phase 4: CSV + browser print-to-PDF; statements under the Accounting menu. Phase 5: XLSX, server-side PDF, separate Reports menu |
| D18 | Attachments deferred to Phase 5/6 |
| D19 | No Phase 5 feature in Phase 4 |
| D20 | First Phase 4 commit: DEVELOPMENT.md shows Phase 3 completed and merged; add the approved PHASE4_PLAN.md |

Mandatory requirements M1–M7:
- M1 statements from immutable journal entries only;
- M2 the period lock covers every posting path;
- M3 the lock is enforced in service/API **and** DB;
- M4 all Phase 1–3 controls preserved;
- M5 forward-only migrations;
- M6 the repo stays public with no real data or secrets;
- M7 baseline `7626619`.

---

## 2. Consistency review — contradictions and gaps found, and how the plan resolves them

| # | Finding | Resolution |
|---|---|---|
| R1 | Draft plan proposed refusing **3900 Opening Balance Equity** in vouchers, but D12 requires JVs against 3900 | Fixed: 3900 is allowed **in JVs only**. Approval for these JVs is C1 |
| R2 | D1 (approval only > ৳50,000) vs D12 ("**approved** Journal Vouchers" for opening balances) can conflict for opening JVs ≤ ৳50,000 | **C1** |
| R3 | D1/D7 name ৳50,000, while a configurable sensitive setting `posting.journalApprovalThreshold` (default 50000) already exists, changeable today by anyone with `settings:APPROVE` | **C2** |
| R4 | D2/D13: once FY-end is locked, the year-end closing entry (dated the FY's last day) would itself be refused by the lock | [TECH] the lock trigger exempts exactly one entry with source `YEAR_END_CLOSE` linked to an approved, unused close approval; nothing else |
| R5 | D13 requires DB-level Admin/Super Admin enforcement. Role codes are created from role names (`codeFromName`); system role codes `SUPER_ADMIN`/`ADMIN` already exist so a custom role gets a suffixed code, but no DB rule stops a later code change | [TECH] new trigger: role `code` immutable; codes `SUPER_ADMIN`/`ADMIN` only on `isSystem` rows. The lock/close triggers check `roles.code` of requester **and** decider |
| R6 | D7 approval and D8 date: the reversal of a large document must post only after approval; by then the original period may be locked | [TECH] the reversal date is resolved **at posting time** (after approval), applying D8 then |
| R7 | Reversing a Receipt/Income/Contra reduces a money account | [TECH] apply the existing overdraw policy to reversal credits, as Phase 3 collection reversals already do (`assertFundsAvailable`). No new rule |
| R8 | Locking while drafts or pending approvals exist dated on/before the new lock date leaves them unpostable | **C4** |
| R9 | D3 "no change that alters historical meaning" — renaming a posted account (e.g. "Rent" → "Salaries") could alter meaning | **C5** |
| R10 | D9/D10 cover AR/AP/SR/Commission; other system accounts (Retained Earnings, COGS, sales revenue, ROUNDING) are not addressed | **C3** |
| R11 | Year-end close preconditions not specified (next FY existing, pending items, 3900 balance) | **C6** |
| R12 | D7/D1 "amount": a JV or reversal has many lines | [TECH] amount = total debits of the journal entry (= total credits). "Strictly above" means > 50,000.00 |
| R13 | Expense/Income tables already have NOT NULL `journalEntryId` | Fits D5 (direct posting, no drafts); only reversal and approval columns needed |
| R14 | Document sequence `docType` is a string column | EX/IN need **no** enum migration; only settings-registry labels and seeding of sequences per FY |
| R15 | `ApprovalType.REVERSAL` and `JOURNAL_VOUCHER` already exist; unlock and close need new types | New enum values `PERIOD_UNLOCK`, `YEAR_END_CLOSE` (enum ADD VALUE in its own migration) |
| R16 | The period lock must reach every posting path (M2). `postJournal` → `openFinancialYearFor` is the single service entry for journals, but stock movements are written by `applyStock` | [TECH] service check in `openFinancialYearFor` **and** in `planStock`/`applyStock`; DB triggers on `journal_entries` **and** `stock_movements` |
| R17 | D16 "never guess" — some accounts are not named in D16 (1500 Advances, 2400 Salaries Payable, 3900 Opening Equity, VAT accounts) | These appear under **Unclassified**, as D16 requires. Transfers between money accounts are internal and excluded from inflows/outflows [TECH] |
| R18 | DEVELOPMENT.md status line stale | D20 — first commit, docs only |

---

## 3. Interpretation points C1–C6 — APPROVED

The owner approved the **Recommendation** column below on 16-12-2026; the Alternative column is not adopted.

| # | Question | Recommendation | Alternative |
|---|---|---|---|
| **C1** | Do JVs that post to **3900 Opening Balance Equity** (D12 opening balances and the 3900 → Capital transfer) always need second-person approval, even when ≤ ৳50,000? | **Yes, always.** Matches D12 wording and Phase 1 decision 13 (every opening import needs second-person approval) | Apply D1 only (approval only above ৳50,000) |
| **C2** | Is the ৳50,000 threshold for D1 and D7 fixed, or the existing configurable setting? Who may change it? | Use the one existing setting `posting.journalApprovalThreshold` (default 50,000) for both D1 and D7, and make it **adminOnly** (Admin/Super Admin with `settings:APPROVE`), like the Q10 round-off rule. The DB trigger reads the stored value | Hard-code ৳50,000 (any change needs a migration) |
| **C3** | Accounts refused in Phase 4 vouchers beyond Inventory (existing), AR/AP outside JV (D9), SR Receivable and Commission Payable (D10) | Refuse in **all** vouchers, expenses and income: Retained Earnings 3300 (year-end close only), COGS 5100, ROUNDING, and inactive VAT accounts. Sales revenue / returns / discount accounts allowed in **JV only**. RV/PV/CV refuse Opening Balance Equity 3900 (JV only, R1) | Allow any non-restricted account in any voucher |
| **C4** | Can the lock move forward while drafts or pending approvals dated on/before the new lock date exist? | **Refuse the lock** and list the blocking items. Also: the lock can only move forward, never past today or past FY end, and only lower through an approved unlock | Lock anyway; blocked items must be rejected or re-dated |
| **C5** | May the **name** of an account that already has postings be changed (D3 "historical meaning")? | Allow name/description edits on posted accounts, fully audit-logged (before/after shown in the account history). Refuse code, type, normal balance, parent and leaf/group changes once posted | Freeze the name too once posted |
| **C6** | Year-end close preconditions | Required: `lockedThrough` = FY end date; next FY already exists; no drafts or pending approvals in the year; ledger integrity checks pass; trial balance balances. A non-zero **3900** balance shows a **warning** only (it is equity and is not closed by the year-end entry) | Make a non-zero 3900 balance block the close |

---

## 4. What exists on `main` (review summary)

Built (Phases 1–3):
- **Posting engine:** `postJournal`, `reverseJournal`, gap-free `nextDocNumber`, `openFinancialYearFor`, `assertFundsAvailable`, WAC `planStock`/`applyStock`, Option A back-dating.
- **DB integrity triggers:** balanced entries; immutable lines, movements and audit; one live posting per document; no group or closed-FY posting; Inventory only from stock sources.
- **RBAC:** `accounting` and `reports` modules exist. Accountant has accounting ALL and reports ALL; Manager has accounting VIEW/EXPORT/PRINT.
- **Approvals:** maker ≠ checker CHECK.
- **Imports:** opening imports (stock, customer, supplier, money accounts), each with second-person approval.
- **Ledger and verification:** helpers `accountBalance`, `customerBalance`, `supplierBalance`, `trialBalanceTotals`; `db:verify` with 17 checks.
- **Tests:** 317 vitest / 32 E2E.

Present but unused:
- Tables: `transactions` (Voucher; `journalEntryId` NOT NULL UNIQUE), `expense_categories`/`expenses`, `income_categories`/`incomes`, `financial_years.isClosed/closedAt` (no close action), `chart_of_accounts` (no management UI), `money_accounts` (options endpoint only).
- Approval types `REVERSAL`, `JOURNAL_VOUCHER`.
- Setting `posting.journalApprovalThreshold`.
- Sequences RV/PV/CV/JV.
- Nav item "Transaction" (`/accounting`) marked phase 4.

Missing: all accounting screens and APIs, statements, period lock, year-end close, opening-balance correction.

Reversals of Phase 1–3 documents: performed directly by an `APPROVE` holder with a reason, date chosen by the user. **Unchanged by Phase 4 (D7)**, except that the period lock now refuses locked dates (M2).

---

## 5. Final module scope and design

Common rules for every Phase 4 posting route [CONFIRMED / TECH]:
- `handler({ permission, body (zod), idempotent: true })`; Idempotency-Key required.
- CSRF and session; per-user rate limit; audit log for create, post, approve, reject, reverse, lock, unlock request, close.
- One DB transaction per posting; numbers from `nextDocNumber` at posting time.
- Money as decimal strings, 2 dp.
- Overdraw policy on every money-account credit, including reversals (R7).
- New DB error codes (`DMS_PERIOD_LOCKED`, `DMS_ACCOUNT_RESTRICTED`, `DMS_APPROVAL_REQUIRED`, `DMS_ADMIN_ONLY`, `DMS_FY_CLOSED_FINAL`, `DMS_ACCOUNT_PROTECTED`) are added to the handler allowlist, so they map to BUSINESS_RULE without leaking IDs.

### M1 — Chart of Accounts management (D3, C5) — Medium

**Features**
- Tree by type, with balances derived as of a date (M1).
- Create a group or leaf under a group of the same type; type and normal balance inherited.
- Edit name and description (C5).
- Deactivate a leaf only at zero balance (D3).
- Delete only a never-posted, non-system account.
- Posted accounts cannot be deleted (D3).

**System accounts.** Code, type, parent and systemKey are locked (D3). Active flag locked [TECH: system accounts are used by posting code]. Name per C5.

**Once posted, any account.** Code, type, normal balance, parent and leaf/group are locked (D3 "historical meaning").

**Enforcement.** Service plus a DB trigger `dms_coa_protect`. Posting to an inactive account is refused in the service and by a DB trigger.

**Screens.** `/accounting/chart-of-accounts` (tree, side panel, account history), plus create/edit dialog.

**API.**
- `GET /api/v1/accounts`
- `GET /api/v1/accounts/options?purpose=jv|rv|pv|cv|expense-category|income-category`; restricted accounts are filtered server-side per D9/D10/C3.
- `POST /api/v1/accounts`, `PATCH /:id`, `POST /:id/deactivate`, `POST /:id/activate`, `DELETE /:id`.

**Tests**
- System-field protection at service and DB level.
- Deactivate with a balance refused.
- Posted-account structural edits refused.
- Inactive-account posting refused.
- Delete only when never posted.
- E2E: add an expense account and see it in the category picker.

### M2 — Money accounts, petty cash, contra (D4) — Medium

- **Create.** Kinds are CASH, BANK and MOBILE.
  - The service creates the CoA leaf and the money account in one transaction.
  - A CASH account (e.g. Petty Cash) gets a **sibling leaf of 1110 under 1100 Current Assets**: the next free code 1115, 1116 … (D4). 1110 is never altered.
  - BANK goes under the 1120 group; MOBILE under 1130.
- **Edit and deactivate.** Edit details (not kind or CoA link). Deactivate only at zero balance (same principle as D3).
- **Account numbers** are masked in lists. Seeds and tests use fake data only (M6).
- **Transfers** between money accounts are **Contra vouchers** (M3).
- **Screens.** `/accounting/money-accounts`.
- **API.** `GET/POST /api/v1/money-accounts`, `PATCH /:id`, `POST /:id/deactivate`; the existing `/options` is unchanged.
- **Tests.** Petty cash is created as a sibling leaf and 1110 is untouched; deactivation with a balance is refused; balances equal `accountBalance`.

### M3 — Vouchers RV / PV / CV / JV (D1, D9, D10, D11, D12, C1–C3) — High

| Type | Rule |
|---|---|
| RV | Dr one money account / Cr allowed non-money accounts. **No AR/AP (D9)** |
| PV | Dr allowed non-money accounts / Cr one money account; overdraw policy. **No AR/AP (D9)** |
| CV | Money account → money account only; overdraw policy on source |
| JV | Any allowed postable account. AR line needs customerId, AP line supplierId (D9, existing PARTY_REQUIRED). Only voucher type that may touch AR, AP, 3900 (D9, D12) |

All types refuse:
- Inventory [CONFIRMED];
- SR Receivable and Commission Payable (D10);
- the C3 list;
- group or inactive accounts.

**Lifecycle**
- Draft → (Pending approval) → Posted → Reversed.
- Drafts may be edited or deleted (they are not posted records).
- `POST /vouchers/:id/post`:
  - JV with total > threshold (D1, C2), **or** JV touching 3900 (C1) → creates a `JOURNAL_VOUCHER` approval request. Status becomes PENDING_APPROVAL; the voucher is locked for editing.
  - A different user with `accounting:APPROVE` approves; posting happens inside the approval transaction.
  - Rejection returns the voucher to DRAFT with the note.
  - Maker = the user who submitted. The existing CHECK enforces maker ≠ checker.
  - Otherwise the voucher posts directly (`accounting:POST`).

**DB enforcement [TECH]**
- Deferred commit rule: lines from source `VOUCHER` on AR/AP are allowed only when the voucher type is JOURNAL (D9).
- Sources VOUCHER/EXPENSE/INCOME may never touch SR_RECEIVABLE or COMMISSION_PAYABLE (D10, extends the existing Inventory rule).
- Trigger on `transactions` status → POSTED: a JOURNAL voucher whose amount > threshold, or which touches 3900, must reference an APPROVED `JOURNAL_VOUCHER` request for that voucher, decided by someone other than the submitter.

**Screens.** `/accounting/vouchers` (list), `/accounting/vouchers/new?type=` (live Dr/Cr difference; Post disabled until balanced), `/accounting/vouchers/:id` (lines, approval trail, reverse), print `(print)/vouchers/:id`.

**API.** `GET /api/v1/vouchers`, `GET /:id`, `POST` (draft), `PATCH /:id` (draft), `DELETE /:id` (draft), `POST /:id/post`, `POST /:id/reverse`. Approval through the existing `POST /api/v1/approvals/:id/decide`, with a new `decide()` branch.

**Opening balances (D12).**
- JVs dated the go-live date against 3900, with approval (C1).
- The 3900 → Capital transfer is a JV, Dr 3900 / Cr 3100 (or the reverse), with approval (C1), made after the M6 verification screen shows the opening position verified.
- Opening stock is **never** corrected here. Inventory is refused in every voucher, and stock corrections go through stock adjustments (D12, [CONFIRMED]).

### M4 — Expenses and other income (D5, D11) — Medium

- Categories map to an active leaf of the right type (expense 6xxx; income 49xx). A category can never map to Inventory, the D10 accounts or the C3 list. Managed with `accounting:EDIT`.
- Expense: Dr category account / Cr money account (overdraw policy). Income: Dr money account / Cr category account [CONFIRMED WORKFLOWS §2.2].
- Posts directly with `accounting:CREATE` + `accounting:POST`; no approval and no drafts (D5).
- Numbers EX- / IN- per FY (D11), from new docType strings `EXPENSE`, `INCOME` (no enum change, R14).
- Employee link hidden (employees are Phase 5).
- **Screens.** `/accounting/expenses`, `/accounting/income`, `/accounting/expense-categories`, `/accounting/income-categories`; print receipt.
- **API.** `GET/POST /api/v1/expenses`, `GET /:id`, `POST /:id/reverse`; the same for `/incomes`; `GET/POST/PATCH /api/v1/expense-categories` and `/income-categories`.

### M5 — Reversals and accounting approvals (D7, D8) — Medium

**Scope.** Phase 4 documents only: vouchers, expenses, income, and opening-balance journals corrected through M6.

**Flow**
- Reason mandatory.
- Amount ≤ threshold (C2): an `accounting:APPROVE` user reverses directly.
- Amount > threshold: the request creates a `REVERSAL` approval. Another `accounting:APPROVE` user decides; maker ≠ checker (D7). The reversal posts in the approval transaction.

**Date (D8, R6).** Resolved at posting time: the original date if FY open and date > `lockedThrough`; otherwise today, within the open period.

**Other rules [TECH].** The original status becomes REVERSED. A second reversal, or reversing a reversal, is refused. The overdraw policy applies to money credits (R7).

**DB [TECH].** A trigger on `journal_entries` insert with source REVERSAL whose original source is VOUCHER/EXPENSE/INCOME and amount > threshold requires a linked APPROVED `REVERSAL` request, decided by someone other than the requester.

**Phase 1–3 reversal routes** (`/sales`, `/purchases`, `/collections`, `/supplier-payments` `…/:id/reverse`) are unchanged (D7), except that the lock refuses dates ≤ `lockedThrough` (M2).

**Approvals inbox.** Filters and detail views for `JOURNAL_VOUCHER`, `REVERSAL`, `PERIOD_UNLOCK`, `YEAR_END_CLOSE`. `canDecide` is extended:
- JOURNAL_VOUCHER and REVERSAL require `accounting:APPROVE`;
- PERIOD_UNLOCK and YEAR_END_CLOSE require a system Admin or Super Admin role **and** `accounting:APPROVE` (D13).

### M6 — Opening balances review and correction (D12) — Medium

- **Screen `/accounting/opening-balances`:**
  - every opening entry (imports and 3900 JVs);
  - totals by category;
  - trial balance as at go-live;
  - net assets brought in vs the 3900 balance;
  - a "verified" status that enables the 3900 → Capital JV.
- **Customer, supplier or money-account opening errors:** reverse that opening journal (M5 rules, D7 threshold) and re-import or post a corrective JV with party (C1 approval). This keeps the AR/AP sub-ledgers reconciled.
- **Opening stock errors:** stock adjustment only (D12).
- **API.** `GET /api/v1/opening-balances/summary`, `POST /api/v1/opening-balances/:journalId/reverse`.

### M7 — Period lock and year-end close (D2, D13, D15, C4, C6, M2, M3) — High

**Lock (D2, D13).**
- `financial_years.lockedThrough DATE NULL`.
- Set by `accounting:APPROVE`; it can only move forward, between FY start and min(FY end, today) (C4).
- Refused while blocking items exist (C4).

**Effect (M2, M3).**
- No journal entry and no stock movement may be dated ≤ `lockedThrough` of its FY.
- **Service:** `openFinancialYearFor` (used by `postJournal` and `nextDocNumber`) plus `planStock`/`applyStock`.
- **DB:** trigger `dms_check_period_lock` on `journal_entries` INSERT and `stock_movements` INSERT. Changing status POSTED → REVERSED on an old entry is allowed; it is not a new posting.
- Covers every path: sales, sales returns, collections, purchases, purchase returns, supplier payments, stock adjustments and counts, opening imports, all Phase 1–3 reversals, and vouchers, expenses, income and their reversals.

**Unlock (D13).**
1. An Admin/Super Admin requests a new, earlier `lockedThrough` with a reason (`PERIOD_UNLOCK`).
2. A **different** Admin/Super Admin approves.
3. The change is applied in the approval transaction.
4. Re-locking later is a normal lock.

**Year-end close (D13, D15, C6).**
1. An Admin/Super Admin requests the close. Close-check results are shown (C6).
2. A **different** Admin/Super Admin approves.
3. In one transaction:
   - post the closing entry (source `YEAR_END_CLOSE`, dated FY end) zeroing all income and expense accounts into 3300 Retained Earnings, **and** 3200 Drawings into 3100 Capital (D15);
   - set `isClosed = true`, `closedAt`;
   - link the approval.
4. A closed FY never reopens (D13). No API exists, and the DB refuses `isClosed` true → false and any `lockedThrough` change on a closed FY.

**DB enforcement of the Admin/Super Admin rule (D13, R5) [TECH].** A trigger on `financial_years` allows:
- a `lockedThrough` decrease only when `lastUnlockApprovalId` changes to an APPROVED `PERIOD_UNLOCK` request for this FY and that exact date, used once (UNIQUE);
- `isClosed` false → true only with `closeApprovalId` set to an APPROVED `YEAR_END_CLOSE` request, used once.

In both cases:
- the requester's and decider's `roles.code` must be in (SUPER_ADMIN, ADMIN) on an `isSystem` role;
- requester ≠ decider.

A roles trigger makes `code` immutable and reserves SUPER_ADMIN/ADMIN for system rows, so a custom role cannot bypass the rule even if granted `accounting:APPROVE`.

**Lock exemption (R4).** Only one `YEAR_END_CLOSE` entry per FY (partial unique index), and only when `closeApprovalId` is being set in the same transaction.

**P&L reporting.** The closing entry is excluded from P&L for the closed year, so the year's profit stays visible; it shows in the Balance Sheet equity.

**Screens.** `/settings/financial-years` gets a lock-through date control, an "Request unlock" dialog, and a "Close year" wizard with the pre-check list.

**API.** `POST /api/v1/financial-years/:id/lock`, `POST /:id/unlock-requests`, `GET /:id/close-check`, `POST /:id/close-requests`; decisions through the approvals API.

### M8 — Statements and exports (D16, D17, M1) — High

**Statements.** All are computed from POSTED and REVERSED journal lines (reversal entries net them). No stored balances are used (M1, D14).
- Trial Balance;
- General Ledger / account statement with drill-down;
- Profit & Loss (excluding `YEAR_END_CLOSE`);
- Balance Sheet;
- Cash Flow, direct method:
  - classified per D16 by account type/subtree: Operating = income, expense, AR, AP; Investing = 1600 subtree; Financing = 3100, 3200, 2500 subtree;
  - every other contra account goes under **Unclassified** (R17);
  - contra between money accounts is excluded;
- Daily Cashbook;
- supplier statement (customer statement exists);
- cash and bank position;
- voucher, expense and income registers.

**Exports.** CSV with formula-injection escaping (cells beginning `= + - @` prefixed with `'`), plus a print-friendly view (browser print to PDF) (D17). Exports are audit-logged.

**Menu.** Accounting → Statements (D17). No separate Reports menu.

**API.** `GET /api/v1/accounting/reports/{trial-balance|general-ledger|profit-loss|balance-sheet|cash-flow|cashbook|supplier-statement|cash-position|registers/:type}`, with `?format=csv` for export.

**Limits.** Date range validated and capped (5 years) to protect the DB.

### M9 — Integrity checks and dashboard — Low–Medium

New `db:verify` checks:
- AR control = Σ customer sub-ledgers; AP control = Σ supplier sub-ledgers;
- Inventory control = Σ qty × WAC;
- every POSTED voucher, expense and income has exactly one live journal entry;
- no entry or movement dated ≤ `lockedThrough` created after the lock was set;
- income and expense accounts of closed FYs net to zero;
- no VOUCHER-source AR/AP lines from non-JV vouchers;
- no VOUCHER/EXPENSE/INCOME lines on SR Receivable, Commission Payable or Inventory;
- every JV > threshold and every 3900 JV has an approved request.

Dashboard (permission-gated): cash and bank balances, today's expenses, month-to-date P&L, pending accounting approvals.

---

## 6. Final module sequence

| Step | Work | Depends on | Complexity |
|---|---|---|---|
| 0 | Docs only (D20): DEVELOPMENT.md — Phase 3 completed and merged at `7626619`; add docs/PHASE4_PLAN.md (this plan + C1–C6 answers) | authorization | Low |
| 1 | Migrations A–E (§7); engine changes: period lock in `openFinancialYearFor` + stock engine, inactive-account refusal, restricted-account rules, error allowlist; adminOnly threshold setting (C2). **Full Phase 1–3 regression must pass before continuing** | 0 | Medium |
| 2 | M1 Chart of Accounts | 1 | Medium |
| 3 | M2 Money accounts / petty cash | 2 | Medium |
| 4 | M4 Expenses & income (direct posting pattern, EX/IN) | 2, 3 | Medium |
| 5 | M3 Vouchers RV/PV/CV, then JV with approval (D1, C1) | 2, 3 | High |
| 6 | M5 Reversals with D7 threshold approval and D8 date; approvals inbox | 4, 5 | Medium |
| 7 | M8 Statements: TB, GL, P&L, BS → Cashbook, Cash Flow, registers, CSV/print | 1–5 | High |
| 8 | M6 Opening balances review, correction, 3900 → Capital | 5, 6, 7 | Medium |
| 9 | M7 Lock UI + unlock approval → year-end close with D15 | 1, 6, 7 | High |
| 10 | M9 db:verify checks + dashboard; nav `DELIVERED_PHASE = 4` | all | Low–Medium |
| 11 | Full regression, E2E, docs (DATABASE, WORKFLOWS, DEVELOPMENT), Draft PR for owner review | all | Medium |

Branch `phase-4` with a Draft PR, created **only after explicit authorization**. No merge without owner approval.

---

## 7. Final database migration plan

All new, forward-only (M5). Names sort after `20261218000200`.

| # | Migration | Contents |
|---|---|---|
| A | `20261219000000_phase4_enums` | `ALTER TYPE "JournalSource" ADD VALUE 'YEAR_END_CLOSE'`; `ALTER TYPE "ApprovalType" ADD VALUE 'PERIOD_UNLOCK'`, `'YEAR_END_CLOSE'`; `CREATE TYPE "VoucherStatus" (DRAFT, PENDING_APPROVAL, POSTED, REVERSED)`. Kept alone because Postgres cannot use a newly added enum value in the same transaction |
| B | `20261219000100_phase4_accounting_docs` | `transactions`: `journalEntryId` → NULL (UNIQUE kept), `voucherNo` → NULL until posted (UNIQUE kept), add `status`, `submittedById`, `submittedAt`, `postedById`, `postedAt`, `approvalRequestId` (UNIQUE), `reversedAt`, `reversalEntryId`, `reversalApprovalId`, `reversalReason`; new `voucher_lines` (voucherId, lineNo, accountId, debit, credit, customerId, supplierId, narration; one-side CHECK; cascade only while the voucher is DRAFT). `expenses`/`incomes`: `reversedAt`, `reversalEntryId`, `reversalApprovalId`, `reversalReason`. CHECKs: POSTED/REVERSED ⇔ journalEntryId NOT NULL ⇔ voucherNo NOT NULL. Triggers: immutability of posted vouchers/expenses/incomes and lines (only → REVERSED with reversal fields); JV approval rule (D1, C1, C2); reversal approval rule (D7). Deferred commit rules: AR/AP only from JOURNAL vouchers (D9); SR Receivable / Commission Payable refused for VOUCHER/EXPENSE/INCOME (D10); C3 restricted accounts |
| C | `20261219000200_phase4_coa_controls` | `dms_coa_protect` (system fields locked; structural fields locked once posted; deactivate only at zero balance; delete only if never posted) (D3, C5); refuse journal lines on inactive accounts; category → account type check |
| D | `20261219000300_phase4_period_lock` | `financial_years.lockedThrough`, `lastUnlockApprovalId` (UNIQUE), `closeApprovalId` (UNIQUE); `dms_check_period_lock` on `journal_entries` and `stock_movements`; `dms_fy_guard` (forward-only lock; unlock/close only with approved, used-once, Admin/Super Admin requester ≠ decider; no reopen; nothing changes on a closed FY); partial unique index one `YEAR_END_CLOSE` entry per FY; `dms_roles_guard` (code immutable; SUPER_ADMIN/ADMIN only on system roles) |
| E | (none needed) | EX/IN sequences are string docTypes (R14); the C2 adminOnly flag is code-level. **No seed of real data**; petty cash is created by the user through M2 (D4) |

**Impact.** Tables in B are empty on every installation (no code writes them), so no data backfill is needed. C and D add checks to existing posting paths. The data they would reject never occurs in Phase 1–3 flows: only active accounts are posted, and no lock exists yet. This is proven by the full regression run and by `db:verify` before and after `migrate deploy` on a Phase 3 database.

**Rollback.** Forward-only. A failed deploy is restored from the pre-deploy backup (backup screen exists).

**Not created (D14).** No FY opening snapshot or any stored balance table.

---

## 8. Final API and permission matrix

Role grants are unchanged (D6). Admin/Super Admin means a user whose role is a **system** role with code SUPER_ADMIN or ADMIN, checked in the service and the DB (D13).

| Endpoint | Method | Permission | Idempotent | Approval |
|---|---|---|---|---|
| `/accounts`, `/accounts/options` | GET | accounting:VIEW | – | – |
| `/accounts` | POST | accounting:EDIT | – | none (D3) |
| `/accounts/:id` | PATCH | accounting:EDIT | – | none (D3) |
| `/accounts/:id/deactivate`, `/activate` | POST | accounting:EDIT | – | none; zero balance (D3) |
| `/accounts/:id` (never posted) | DELETE | accounting:DELETE | – | – |
| `/money-accounts` | GET | accounting:VIEW | – | – |
| `/money-accounts`, `/money-accounts/:id` | POST / PATCH | accounting:EDIT | – | – |
| `/money-accounts/:id/deactivate` | POST | accounting:EDIT | – | zero balance |
| `/vouchers`, `/vouchers/:id` | GET | accounting:VIEW | – | – |
| `/vouchers` (draft) | POST | accounting:CREATE | – | – |
| `/vouchers/:id` (draft) | PATCH / DELETE | accounting:EDIT / DELETE | – | – |
| `/vouchers/:id/post` | POST | accounting:POST | yes | JV > threshold (D1) or JV on 3900 (C1) |
| `/vouchers/:id/reverse` | POST | accounting:APPROVE | yes | > threshold (D7) |
| `/expenses`, `/incomes` (+ `/:id`) | GET | accounting:VIEW | – | – |
| `/expenses`, `/incomes` | POST | accounting:CREATE **and** accounting:POST | yes | none (D5) |
| `/expenses/:id/reverse`, `/incomes/:id/reverse` | POST | accounting:APPROVE | yes | > threshold (D7) |
| `/expense-categories`, `/income-categories` | GET / POST / PATCH | accounting:VIEW / EDIT | – | – |
| `/opening-balances/summary` | GET | accounting:VIEW | – | – |
| `/opening-balances/:journalId/reverse` | POST | accounting:APPROVE | yes | > threshold (D7) |
| `/financial-years/:id/lock` | POST | accounting:APPROVE | yes | none (D13) |
| `/financial-years/:id/unlock-requests` | POST | Admin/Super Admin + accounting:APPROVE | yes | PERIOD_UNLOCK by another Admin/Super Admin |
| `/financial-years/:id/close-check` | GET | accounting:VIEW | – | – |
| `/financial-years/:id/close-requests` | POST | Admin/Super Admin + accounting:APPROVE | yes | YEAR_END_CLOSE by another Admin/Super Admin |
| `/approvals/:id/decide` — JOURNAL_VOUCHER, REVERSAL | POST | accounting:APPROVE; maker ≠ checker | yes | – |
| `/approvals/:id/decide` — PERIOD_UNLOCK, YEAR_END_CLOSE | POST | Admin/Super Admin + accounting:APPROVE; maker ≠ checker | yes | – |
| `/accounting/reports/*` | GET | reports:VIEW (+ accounting:VIEW for GL / Cashbook) | – | – |
| `/accounting/reports/*?format=csv` | GET | reports:EXPORT | – | – |
| print views | GET | reports:PRINT | – | – |
| `/settings` — `posting.journalApprovalThreshold` | PATCH | settings:APPROVE + Admin/Super Admin (C2) | – | – |

Effective access with today's grants:
- **Accountant:** all accounting and reports actions, but **not** unlock or close.
- **Admin / Super Admin:** everything, including unlock and close requests and decisions.
- **Manager:** view, export and print only.
- **Sales Manager, SR, Data Entry Operator:** no accounting access.

---

## 9. Accounting impact

| Document | Debit | Credit | Source |
|---|---|---|---|
| RV | money account | allowed non-AR/AP accounts | VOUCHER |
| PV | allowed non-AR/AP accounts | money account | VOUCHER |
| CV | destination money | source money | VOUCHER |
| JV | any allowed (AR/AP with party; 3900 with approval) | any allowed | VOUCHER |
| Expense | category expense account | money account | EXPENSE |
| Income | money account | category income account | INCOME |
| Opening balance (other) | asset / 3900 | 3900 / liability, capital | VOUCHER (JV) |
| 3900 → Capital | 3900 | 3100 (or reverse if debit balance) | VOUCHER (JV) |
| Reversal | mirror | mirror | REVERSAL |
| Year-end close | income accounts; 3100 for drawings | expense accounts; 3200; net to 3300 | YEAR_END_CLOSE |

Every entry balances (existing deferred trigger). Inventory, SR Receivable and Commission Payable are never reachable from Phase 4 documents. No editable balances exist anywhere.

---

## 10. Controls preserved (Step 4, M4)

| Control | How |
|---|---|
| Double-entry, Dr = Cr | Only `postJournal` writes lines; existing deferred DB trigger |
| Transaction-safe posting | One DB transaction; row locks on sequences and FY; idempotency keys |
| Immutable posted records | Existing triggers + new triggers on posted vouchers, expenses, incomes, voucher lines, closed FYs |
| Reversal not deletion | Deletes only for drafts and never-posted accounts |
| Audit logging | All create / post / approve / reject / reverse / lock / unlock / close / export |
| Permission-controlled sensitive operations | Matrix §8; Admin/Super Admin restriction in service and DB (D13) |
| Maker-checker | JV > threshold and 3900 JVs; reversals > threshold; unlock; close; existing Phase 1–3 approvals unchanged; DB CHECK maker ≠ checker |
| No unauthorized balance editing | No balance columns; statements from journal lines (M1, D14) |
| WAC, no negative stock | Phase 4 documents create no stock movements; the lock only adds a restriction; Option A back-dating unchanged |
| Phase 1–3 rules | Unchanged (D7); full regression must pass without changing existing test expectations, except wording where a new menu item appears |

---

## 11. Testing strategy

**Unit (vitest)**
- Voucher validation: balance, line count, decimal math.
- Restricted-account rules by voucher type (D9, D10, C3).
- Threshold logic (`> 50,000.00` vs `= 50,000.00`).
- D8 date resolution.
- Lock-date validation (C4).
- Cash-flow classification, including Unclassified.
- CSV escaping.

**Integration (real PostgreSQL)**
- **Each posting type.** RV, PV, CV, JV, expense and income produce correct lines and numbers (RV/PV/CV/JV/EX/IN).
- **D1.** A JV of exactly ৳50,000.00 posts directly; ৳50,000.01 requires approval. The maker cannot approve. A rejected JV never posts. Approval posts exactly once (idempotent).
- **C1.** A 3900 JV of any amount requires approval.
- **D9/D10/C3.** AR/AP refused on RV/PV (service **and** DB direct insert). JV AR/AP without party refused. SR Receivable, Commission Payable and Inventory refused everywhere.
- **D7/D8.** Reversal ≤ threshold is direct; > threshold needs approval with maker ≠ checker. The date falls back to today when the original period is locked or closed. Overdraw policy applies on reversal. Double reversal refused. Phase 1–3 reversal tests unchanged and passing.
- **D3/C5.** System account protection; posted-account structural changes refused; deactivation with a balance refused.
- **D4.** Petty cash is created as 1115 and 1110 is unchanged.
- **M2/M3 lock.** For **every** posting path, a document dated ≤ `lockedThrough` is refused by the service **and** by a raw DB insert: sale, sale reversal, sales return, collection, collection reversal, purchase, purchase reversal, purchase return, supplier payment, stock adjustment, stock count adjustment, opening stock import, customer/supplier/money opening imports, voucher, expense, income, and their reversals. A document dated after the lock succeeds.
- **D13.**
  - Accountant can lock but cannot request or decide unlock or close.
  - A custom role holding `accounting:APPROVE` and `settings:APPROVE` cannot unlock or close (service **and** DB).
  - An Admin cannot approve their own request.
  - A second Admin's approval applies the request once; reusing the approval is refused.
  - A closed FY cannot reopen (DB refuses the direct UPDATE).
  - A role code change is refused.
- **Year-end close (D15, C6).** Income and expense net to zero; Retained Earnings = net profit; Drawings moved to Capital; P&L for the closed year still shows the profit; preconditions enforced; next-FY postings work.
- **Statements (M1).** Golden-number scenario:
  - TB balances;
  - P&L net profit = change in equity;
  - Balance Sheet balances;
  - Cash Flow closing = money-account balances;
  - Cashbook closing = account balance;
  - AR/AP/Inventory reconciliation;
  - Unclassified bucket appears for an advance payment.
- **Concurrency.** Two postings racing the lock; gap-free numbering under parallel posting; double-submit with the same Idempotency-Key.
- **Security.** Permission denial per role and endpoint; CSRF required; CSV formula injection escaped; no internal IDs in error messages.

**E2E (Playwright, full suite only)**
- **Accountant month:** create petty cash; post expense and income; post a PV; post a JV ≤ ৳50k directly; submit a JV > ৳50k; a second user approves; view TB, P&L, BS, Cash Flow and Cashbook; export CSV; print; lock the month; a back-dated sale is refused.
- **Admin pair:** Admin A requests an unlock; Admin B approves; Admin A requests year-end close; Admin B approves; the year shows closed.
- **Read-only and blocked roles:** Manager is read-only; Data Entry Operator and SR see no Accounting menu.

**Regression and CI.**
- All 317 vitest and 32 E2E Phase 1–3 tests pass.
- `db:verify` passes: the 17 existing checks plus the new M9 checks.
- Migration-order check and build pass.
- The migration is tested from an empty DB and on a Phase 3-state DB.
- The secret scan finds nothing.

---

## 12. Acceptance criteria (Phase 4 done when)

1. CoA and money accounts are manageable per D3/D4; system accounts and posted-account history cannot be altered; petty cash is a sibling leaf; 1110 is untouched.
2. RV, PV, CV, JV, expense and income post balanced entries with RV/PV/CV/JV/EX/IN numbers. AR/AP are reachable only through JVs with a party. Inventory, SR Receivable and Commission Payable are never reachable. The overdraw policy is enforced.
3. JVs > ৳50,000 (and 3900 JVs per C1) post only after a different approver approves; enforced in service and DB.
4. Phase 4 reversals follow D7/D8; Phase 1–3 reversal rules are unchanged; nothing posted can be edited or deleted.
5. The period lock blocks **every** posting path at service and DB level (M2, M3).
6. Unlock and year-end close need two different system Admin/Super Admin users, enforced in API, service and DB; custom roles cannot bypass this; closed years never reopen.
7. Year-end close zeroes income and expense into Retained Earnings and moves Drawings into Capital.
8. All statements are derived from journal entries (M1). TB, P&L, BS, Cash Flow (with an explicit Unclassified line) and Cashbook reconcile. CSV and print work under the Accounting menu.
9. `db:verify` passes, including the AR/AP/Inventory reconciliations and the new checks.
10. Both CI jobs pass. No existing migration has changed. No secrets or real data are committed. The repo is still public. Docs are updated (D20).

---

## 13. Complexity estimates

| Item | Complexity |
|---|---|
| Migrations A–D + engine changes | Medium |
| M1 CoA | Medium |
| M2 Money accounts / petty cash | Medium |
| M3 Vouchers incl. JV approval | High |
| M4 Expenses & income | Medium |
| M5 Reversals & approvals | Medium |
| M6 Opening balances | Medium |
| M7 Period lock & year-end close (incl. DB Admin enforcement) | High |
| M8 Statements & exports | High |
| M9 Checks & dashboard | Low–Medium |
| **Phase 4 overall** | **High** |

---

## 14. Remaining risks

| Risk | Impact | Mitigation |
|---|---|---|
| The lock trigger rejects a legitimate Phase 1–3 path (e.g. user-chosen reversal date) | High | Every path covered by tests (§11); clear `DMS_PERIOD_LOCKED` message telling the user to use an open date |
| DB-level Admin check depends on role codes | Medium | `dms_roles_guard` makes codes immutable and reserves SUPER_ADMIN/ADMIN for system rows; tested with a custom role |
| Single Admin installation cannot unlock or close (needs two Admin/Super Admin users) | Medium | Operational: the business must keep at least two Admin/Super Admin accounts. The close wizard warns when fewer than two exist. **Please note** |
| Wrong year-end close is permanent (D13) | High | C6 pre-checks; preview; backup prompt before close; mistakes corrected by JV in the next year |
| Threshold setting changes alter approval needs (C2) | Medium | adminOnly + `settings:APPROVE` + audit; pending requests keep the threshold in force at submission |
| Unclassified Cash Flow bucket may be large (advances, salaries payable, opening equity) | Low | Shown explicitly per D16; any added classification is a future owner decision |
| Statement performance without snapshots (D14) | Medium | Existing indexes; capped ranges; performance test with synthetic (fake) volume; revisit in Phase 6 |
| Enum additions in Postgres | Low | Separate migration A |
| Scope creep from Phase 5 | Medium | §15 list; D19 |
| Public repository exposure | Medium | No real data or secrets; fake fixtures only; existing CI and review |

Dependencies: Phase 4 depends only on merged Phases 1–3 (`7626619`). Phase 5 depends on Phase 4's vouchers, lock and statements.

---

## 15. Deferred to Phase 5 or later (D17, D18, D19)

**Phase 5**
- Full SR/DSR management: hierarchy, assignments, SR dashboard.
- SR Receivable, field cash and DSR settlement.
- Commission rules, accrual and payment.
- Sales and collection targets; SR performance.
- SMS/email (credentials via environment variables only), including low-stock alerts.
- Management and operational reports; XLSX and server-side PDF; a separate Reports menu.
- Employees and salary postings.
- Credit-limit override rule changes.

**Phase 5/6**
- Voucher attachments and file storage (D18).

**Phase 6**
- CSP nonces, HSTS, performance tuning, backup/restore drills, deployment.

**Excluded unless the owner asks**
- Stock-count workflow changes.
- VAT return reports.
- Multi-warehouse, multi-currency.
- Bank-statement import and reconciliation.
- FY opening snapshots (D14).

---

*End of plan. Approved by the owner on 16-12-2026 (D1–D20, M1–M7, C1–C6 as recommended).*

---

## 16. As built (Steps 0–11, 16-12-2026) and deviations from the plan

Every owner decision (D1–D20), requirement (M1–M7) and interpretation point (C1–C6) was built as approved. The table lists where the implementation differs from the text of §5–§8, and why. None changes a business rule.

| Commit | Step | Work |
|---|---|---|
| `9d96276` | 0 | Docs: Phase 3 completed; this plan added (D20) |
| `670a854` | 1 | Migrations A–D, engine guards (period lock, inactive / restricted accounts), adminOnly threshold (C2) |
| `2cf3f22` | 2–3 | Chart of Accounts (M1), money accounts and petty cash (M2) |
| `90f03e3` | 4–6 | Expenses and income (M4), vouchers with JV approval (M3), reversals and approvals inbox (M5) |
| `1ff4caf` | 7 | Statements, registers, CSV and print (M8) |
| `f0cf04f` | 8 | Opening balances review and correction (M6) |
| `4f1dea8` | 9 | Period lock, unlock and year-end close (M7) |
| `1f2040b` | 10 | 10 new `db:verify` checks and dashboard widgets (M9) |
| Step 11 commits | 11 | Upgrade test, security scan, migrations `…000900` and `…001000`, `scripts/restore.sh` fix, docs |
| Final review commit | — | Migration `…001100` (approval and audit integrity, write key), `npm run db:register-write-key`, tests, docs |

| # | Plan text | As built | Why |
|---|---|---|---|
| A1 | §7: migrations A–D, "E (none needed)" | Six more forward-only migrations: `…000400` EX / IN prefixes, `…000500` voucher amount CHECK correction, `…000600` opening-balance correction, `…000700` period controls, `…000800` database timestamps, `…000900` no TRUNCATE, `…001000` posted Phase 2 document guards, `…001100` approval and audit integrity (docs/DATABASE.md §11) | 000400: the seeded EXPENSE / INCOME sequences carried EXP- / INC-, so D11 needed the rename (only of unused sequences). 000500: correction of a CHECK in 000100 (forward-only instead of editing it). 000600: D12 corrections needed the party opening figure to follow the ledger. 000700: Step 9 requirements (blockers list shared by screen and database, applied-once unlock table, row locking between lock and postings). 000800: Step 10 lock check needs database time. 000900 and 001000: Step 11 security findings (001000 approved by the owner on 16-12-2026). 001100: Phase 4 final review (approved by the owner on 16-12-2026) |
| A2 | §7 D: `lastUnlockApprovalId` used once | Kept, plus table `financial_year_unlocks` recording every applied unlock (immutable) | An approval could otherwise be re-used after a later unlock replaced `lastUnlockApprovalId` |
| A3 | C6 close preconditions | Also: **earlier financial years must be closed** | Closing years out of order would put the wrong opening retained earnings into a later close |
| A4 | §8: `POST /approvals/:id/decide` | The existing route `POST /approvals/:id/decision` (Phase 1 name) with `approvals:APPROVE` + the per-type `canDecide` rules of §8 | Keeps the Phase 1–3 API unchanged |
| A5 | §8: `/expenses`, `/incomes` POST need CREATE and POST | Route requires `accounting:CREATE`; the service also requires `accounting:POST` (refused with 403) | Same effect; one check place for every caller |
| A6 | M9 dashboard | `/api/v1/dashboard` now computes only the sections the user may see (others `null`) | Before Step 10 the API returned every section to any dashboard user (found in Step 10) |
| A7 | M9 checks | 10 checks (plan listed 8); added "applied unlocks approved by two Admins once" and "party opening figures equal the ledger" | Cover the Step 9 and M6 rules |
| A8 | — | `package.json` override `effect` 3.22.6 | `npm audit` high advisory GHSA-7589-6fvf-x4pw in `effect` ≤ 3.22.0, pulled in by Prisma 7.10.1's CLI config loader; npm's own fix was a downgrade to Prisma 6. The override is a patch release of the same line; Prisma validate / generate / migrate / seed verified |
| A9 | §7 Rollback: restore from the pre-deploy backup | `scripts/restore.sh` now empties the schema inside the restore transaction | The upgrade test showed `pg_restore --clean` could not restore over a half-applied migration (new objects depend on old ones) |
| A10 | §7 / §11: approvals and audit entries written by the application | New required secret `DMS_DB_WRITE_KEY`: the database accepts approval and audit writes only from transactions carrying it, and enforces the approval workflow itself (migration `…001100`). Deployment: set the key, `migrate deploy`, `db:seed` (registers it), then start | Final review: direct SQL could forge an APPROVED request or audit entries. Database roles were not changed (owner: Phase 6) |

**Known limitations (reported to the owner, not changed without approval):**
- ~~Posted Phase 2 documents protected by the service only~~: fixed by migration `…001000` (owner's approval of 16-12-2026).
- **Database protection is not tamper-proof.** The application's database role owns the tables, so anyone with that role's credentials (or a superuser) can disable triggers or replace `dms_app_key_hash()` with DDL. ~~Direct SQL can insert an already-approved approval request~~: fixed by migration `…001100` (no key, no approval or audit write); whoever holds both the server's write key and the database login can still act in an entitled user's name. Phase 6: a separate migration-owner role and a runtime role with data-only grants. Details: docs/DATABASE.md §11, "Limits of the database protection".
- **Write key in logs:** `DMS_DB_WRITE_KEY` travels as a bound query parameter; if PostgreSQL logs query parameters it would be written to the log. Production must keep parameter logging off.
- No Content-Security-Policy and no HSTS header yet (Phase 6; HSTS belongs on the HTTPS reverse proxy).
- Unlock and year-end close need two Admin / Super Admin users (§14).
