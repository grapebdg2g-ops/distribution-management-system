# Phase 5 Step 5 — Targets and performance: implementation plan

> **Status:** APPROVED and IMPLEMENTED — implementation approved by the owner 18-12-2026 (commit `48930cb`). Revision 2 approved 17-12-2026 (T1–T15, §2; U1–U5, §14, final rules below). Implemented on branch `phase-5` in commit `48930cb` (see DEVELOPMENT.md, Phase 5 table, and docs/PHASE5_PLAN.md §20).
>
> **U1–U5 as approved:** U1 original document dates; the Accounting Period Lock prevents posting into locked periods. U2 negative achievement and percentages are shown as they are. U3 CSV exports audited with user, time, filters and row count, no exported data. U4 existing targets of inactive representatives may be edited while unfrozen; no new targets for inactive representatives. U5 list and CSV requests cover at most 24 months; this does not restrict which unfrozen month can receive a target.
>
> **Step numbering:** Step 5 = Targets, as in `docs/PHASE5_PLAN.md` §15. This replaces the earlier "Employee and Salary" naming noted in §19.1 item 10. Staff and salary is Step 6.

## 0. Sources reviewed (read-only)

**Plan rules** (`docs/PHASE5_PLAN.md`):

| Reference | What it says |
|---|---|
| P5-Q10 | Monthly targets. Sales and collection targets are separate. Amounts only. Achievement from posted data. Frozen once that period's commission statement is posted. |
| P5-Q11 | One report service. |
| B6 | The invoice's rep is stamped at posting. |
| B8 | Sales achievement = invoices − returns posted in the month. Collection achievement = posted collections allocated in the month to the rep's invoices. |
| C1 | Allocations count for the invoice's rep. |
| §4 M3 | Shared definitions and one query layer with commission. Collection achievement does not deduct returns. |
| §4 M4 | The targets module itself. |
| §4.1 | Worked example. |
| §5, §6, §7, §11, §15, §16 item 6 | Migration, services, endpoints, UI, tests, step order, acceptance. |

**Code** (as built, Steps 1–4):

| Area | Location |
|---|---|
| Phase 1 table | `sales_targets` |
| Commission events | `src/server/modules/sr/commission.ts` (`sourceEvents`, `computeStatement`, `decideStatement`) |
| Commission database rules | migration `20261220000600_phase5_commission` |
| Invoice reversal | `src/server/modules/sales/service.ts` (`reverseSale`) |
| Collection reversal | `src/server/modules/sales/collections.ts` (`reverseCollection`) |
| Field-collection reversal | `src/server/modules/sr/field-collections.ts` |
| Permissions | `src/lib/permissions.ts` |
| Scoping | `src/server/modules/sr/scope.ts` |
| CSV | `src/server/http/csv.ts`, `src/lib/imports.ts` (`csvCell`) |
| Navigation | `src/lib/nav.ts` |

## 1. Existing implementation inventory

| Area | Existing | Reuse / change |
|---|---|---|
| `sales_targets` (Phase 1 init) | `id`, `repId` (foreign key, restrict), `periodStart` DATE, `periodEnd` DATE, `salesTarget` DECIMAL(18,2) NOT NULL, `collectionTarget` DECIMAL(18,2) DEFAULT 0. Unique (`repId`, `periodStart`). No checks, guards, audit columns or truncate protection. | Reuse the table. Add columns, checks and guards in a new migration (§7). |
| Model `SalesTarget`; `SalesRepresentative.targets` | Generated, unused. | Reuse and extend. |
| Data | Nothing writes the table (no seed, script, service or test). | The migration still validates any existing rows. |
| Service, API, UI, report, nav entry | None. | New (§8). |
| Permissions | `sr` module; grants listed in §6. | Reuse. No new permission (T3). No grant changed. |
| Self-service scoping | `scopeOf(auth)` → `{ repId }`; `handler({ selfService })`; `pageAccess(…, { selfService })`. | Reuse unchanged. |
| Posted-activity queries | `commission.ts` `sourceEvents()` (private). | Move into the shared layer under the T13 restrictions (§9). |
| Commission statements | One per rep and month. Status DRAFT → SUBMITTED → POSTED; a **rejection returns it to DRAFT**. Posting happens in `decideStatement` after `lockStatement` (`SELECT … FOR UPDATE`). At most one non-posted statement per rep (`commission_statements_one_open`). | Read only, by the freeze. No change. |
| CSV | `csvResponse` (UTF-8 BOM); `csvCell` neutralises formula prefixes. | Reuse. |
| `db:verify` | 36 checks. | +2 (§11). |

## 2. Owner decisions T1–T15 (17-12-2026) — DECIDED

| # | Decision |
|---|---|
| T1 | Sales achievement uses **goods value after discounts**: invoice `subtotal − invoiceDiscount`; return `total`. VAT, delivery charge and round-off are excluded. |
| T2 | **Invoice and collection reversals count negatively in the month of the reversal.** Previously completed months stay unchanged. |
| T3 | Target management requires **`sr:EDIT`**. |
| T3b | **No** second-person approval. |
| T4 | A target stays editable until the corresponding monthly commission statement is **posted**. |
| T5 | **No deletion**; set a target to zero when necessary. **No new target in a frozen month.** |
| T6 | Any past or future **unfrozen** month may receive a target. |
| T7 | SR users see **only their own** targets and performance, not their DSRs'. |
| T8 | **Inactive reps cannot receive new targets.** Historical records stay visible. |
| T9 | Customer reassignment does not change existing target ownership or achievement. Authorized users may edit targets before the freeze. |
| T10 | A **zero target** shows the achievement percentage as `—`. |
| T11 | Bulk creation and import are **excluded**. |
| T12 | **CSV export is in Step 5**; the dashboard widget stays in Step 9. |
| T13 | A shared commission/target query layer is permitted, subject to §2.1. |
| T14 | Refused edits to frozen targets need **no** separate audit record. |
| T15 | Achievement percentages use **2 decimal places, half up**. |

### 2.1 T13 mandatory compatibility requirements

Step 4 Commission is approved. The shared-query refactoring must keep the exact existing Step 4 behaviour and results:
- the commissionable value formula max(0, min(A − F, N − C)) and the G2 cash-refund handling (F = `refundAmount` of posted returns);
- collection and return event dates: allocation `COALESCE(allocatedOn, payment date)`, return `date`, reversal = the reversal journal's date;
- reversal handling (`X:` events);
- effective commission rates (`ruleResolver`, rule in force on each event's date);
- half-up rounding;
- posted statement immutability;
- existing approval and permission controls.

**How this is guaranteed (§9):**
- The two existing SQL statements move **verbatim** (text unchanged) into the shared module.
- `commission.ts` keeps its event construction, keys and ordering.
- No database object of migration 000600 is changed.
- An equality test compares the event list and statement output before and after the move.
- Every existing commission unit and integration test, and `db:verify` (36/36), must pass **unchanged**.

**If any result differs, the work stops and the exact difference is reported to the owner before anything else proceeds.**

## 3. Scope and exclusions

**In scope:**
1. Monthly sales and collection targets per rep (SR or DSR).
2. Create, and edit until the freeze; never delete.
3. Achievement from posted data through the shared query layer.
4. Targets page (office view and read-only self-service view), set/edit dialogs, rep-detail tab, drill-down.
5. CSV export (T12).
6. API, validation, audit, error codes.
7. Migration with checks and guards.
8. `db:verify` +2 checks.
9. Unit, integration and E2E tests.
10. Docs (`DEVELOPMENT.md`, `docs/DATABASE.md` §12, `docs/PHASE5_PLAN.md` as-built notes).

**Excluded:**
- Product or quantity targets.
- Team roll-up and supervisor views (T7).
- Bulk creation or import (T11).
- Second-person approval (T3b).
- Any link to commission amounts, bonus, salary or journals. Targets post nothing.
- Reports menu, XLSX, PDF and print (Step 8). Dashboard widget and `DELIVERED_PHASE = 5` (Step 9).
- Notifications. Steps 6–10. Phase 6.
- Any change to Step 4 rules, statements, approvals or database objects.

## 4. Business rules and exact formulas

### 4.1 Definitions

| Term | Definition |
|---|---|
| Rep R, month M | A calendar month, from its first to its last day. All document dates are DATE values in the Asia/Dhaka business calendar. |
| Posted invoice | A `sales` row with a posting journal (`journalEntryId IS NOT NULL`): status POSTED, or REVERSED (posted, then reversed). This is the same set commission uses. |
| Invoice's rep | `sales.salesRepId`, stamped at posting (B6). Invoices without a rep count for nobody. |
| N(s) | `subtotal − invoiceDiscount` of invoice *s* (T1; the same N as commission G1). |
| Invoice reversal date | The date of the journal entry with `reversalOfId = s.journalEntryId`. |
| Posted return | A `sales_returns` row with `status = 'POSTED'`. Its `saleId` is always a posted invoice (Phase 3 database rule). |
| Return value | `total` = Σ of the return lines. Each line is the net (after-discount) goods credit for the quantity returned. The database checks that the lines add up to the total and stay within the line's net value. |
| Allocation date | `COALESCE(allocatedOn, payment.date)` (G8). The same date commission uses. |
| Collection reversal date | The date of the journal entry with `reversalOfId = payment.journalEntryId`. This covers office collections, field collections, and a payment at sale reversed together with its invoice. |
| "In M" | The document's date lies between the first and last day of M. |

### 4.2 Sales achievement (B8, T1, T2)

```
SA(R, M) =   Σ N(s)        over posted invoices s with rep R and s.date in M
           − Σ N(s)        over invoices s with rep R whose reversal date is in M
           − Σ r.total     over posted returns r on invoices with rep R and r.date in M
```

### 4.3 Collection achievement (B8, C1, T2)

```
CA(R, M) =   Σ a.amount    over allocations a to posted invoices with rep R, allocation date in M
           − Σ a.amount    over those allocations whose collection was reversed, reversal date in M
```

- Every collection allocated to the invoice counts, whoever collected and whatever the collection's rep: office, field and at-sale payments alike (C1, D3).
- **Returns and refunds are not deducted** (§4 M3 intended difference).
- An allocation whose collection was later reversed **still counts in its original month**. It counts negatively only in the reversal month (T2: completed months unchanged). Commission handles these allocations the same way (`A:` and `X:` events), so the two cannot disagree.

### 4.4 Percent and variance (T10, T15)

- `% = achieved ÷ target × 100`, rounded **half up to 2 decimals**.
- A target of 0 → `—` (T10).
- No target set for the month → target "Not set" and `—`.
- `variance = achieved − target`.
- Achievement can be negative after reversals or returns (U2).

### 4.5 Target rules

| # | Rule |
|---|---|
| R1 | One record per rep and month. Sales and collection targets are both ≥ 0, in ৳ with 2 decimals. |
| R2 | Created and edited with `sr:EDIT` (T3). No second-person approval (T3b). |
| R3 | Editable until the rep's commission statement for that month is **POSTED** (T4). Draft, submitted, or rejected-and-back-to-draft statements do not freeze it. A month with no statement stays editable. |
| R4 | No new target in a frozen month. No deletion; zero is used instead (T5). |
| R5 | Any unfrozen past or future month (T6). |
| R6 | A new target only for an **active** rep (T8). Existing records of inactive reps stay visible. Editing an existing unfrozen target of a rep who later became inactive: see U4. |
| R7 | A customer reassignment changes neither targets nor achievement, because achievement follows the stamped invoice rep (T9, B6, C1). |
| R8 | Achievement is never stored. It is always computed from posted data. |
| R9 | Self-service: own rep only, read-only (T7, P5-Q5). |

### 4.6 Worked examples (illustrative figures)

**Example 1 — Sales achievement, T1.** Rep A. January target: sales ৳25,000.

| Document | Date | Figures | N |
|---|---|---|---|
| INV-1 | 10-01 | subtotal 20,500, invoice discount 500, delivery 300 → grand 20,300 | **20,000.00** |
| INV-4 | 20-01 | subtotal 5,999.60, round-off +0.40 → grand 6,000.00 | **5,999.60** |

- **SA(A, Jan) = 25,999.60.**
- % = 25,999.60 ÷ 25,000 × 100 = 103.9984 → **104.00 %**. Variance **+999.60**.
- Delivery charge, round-off and VAT are excluded.

**Example 2 — Return in a later month.** A return on INV-1 dated 03-03 has total ৳2,000 (৳1,000 refunded in cash, ৳1,000 credited).
- SA(A, Mar) includes **−2,000**. SA(A, Jan) stays 25,999.60.
- CA(A, Mar) is **unchanged**, because returns and refunds do not reduce collection achievement.
- Commission: the March statement carries the clawback, per G2.

**Example 3 — Collection achievement, the §4.1 case.** INV-1 (rep A, January), INV-2 (rep B, 05-02, N 15,000). FC-1 ৳25,000 is entered by B, posted 11-02, and allocated 11-02 as INV-1 ৳20,000 and INV-2 ৳5,000.

| Rep | CA, February | SA, February |
|---|---|---|
| A | **20,000.00** | 0 (INV-1 was January) |
| B | **5,000.00** | **15,000.00** |

- A February collection target of ৳30,000 → 66.6667 → **66.67 %**.
- A collection target of 0 → **`—`**.
- The office-collection variant (D3) gives the same figures.

**Example 4 — Allocation made later (G8).** A payment of ৳3,000 dated 28-02 has ৳1,000 allocated on 05-03 to INV-2. The ৳1,000 counts in **B's March** CA. Any part allocated on 28-02 counts in February.

**Example 5 — Customer reassignment.** The customer moves from A to B on 01-02. INV-1 (January, A) stays A's. Its February collection counts for **A** (Example 3). Targets of A and B are unchanged (T9).

### 4.7 Reversal examples (T2)

**R-A — Collection reversed in a later month.** Collection C-7 ৳10,000, dated 20-02, is allocated on 20-02 to INV-3 (rep A), then reversed with date 05-03.
- CA(A, Feb) **+10,000**. It stays +10,000 after the reversal.
- CA(A, Mar) **−10,000**.
- With other March allocations of ৳6,000: CA(A, Mar) = **−4,000**. Against a March target of ৳8,000: % = **−50.00 %**, variance **−12,000** (U2).
- Commission is identical in shape: an `A:` event on 20-02 and an `X:` event on 05-03.

**R-B — Split collection reversed.** FC-1 (Example 3) is reversed with date 10-03.
- CA(A, Mar) **−20,000**; CA(B, Mar) **−5,000**.
- February stays A 20,000 / B 5,000.

**R-C — Invoice reversed in a later month, with its payment at sale.** INV-5 (rep A) is dated 26-02, N 12,000, with ৳4,000 paid at sale (allocated 26-02). It is reversed with date 02-03, which is allowed because it has no returns and no later allocations.

| | February | March |
|---|---|---|
| SA(A) | +12,000 | −12,000 |
| CA(A) | +4,000 | −4,000 (the payment at sale is reversed with the invoice, on the same date) |

February is unchanged.

**R-D — Invoice reversed in the same month.** INV-6 (rep A) is dated 10-03 with N 3,000 and reversed 15-03. SA(A, Mar) net = **0**.

**R-E — Reversal dated back into an earlier month.** A reversal of an invoice dated 10-02, entered on 03-03 with date 25-02, counts in **February** (the month of the reversal date). See U1.

## 5. Freeze behaviour and concurrency

**Frozen** = a `commission_statements` row exists for (`repId`, `month = periodStart`) with `status = 'POSTED'`. Posting is final (Step 4 database guard), so a frozen month never unfreezes.

| Situation | Result |
|---|---|
| No statement, or a DRAFT or SUBMITTED one | Create and edit allowed (T4, T6). |
| Statement rejected (returns to DRAFT) | Editable again. |
| Statement POSTED, including a ৳0 statement with no journal | UPDATE refused with `DMS_TARGET_FROZEN`; INSERT refused (T5). |
| DELETE (any month) | Always refused with `DMS_TARGET_IMMUTABLE` (T5). |

The freeze covers the **target amounts**. Achievement is computed (R8). Under T2 it does not change for completed months through forward-dated reversals. U1 covers back-dated documents.

**Enforcement in two layers:**
1. **Service:** `setTarget` and `updateTarget` check the freeze and return a clear 422 message: "Targets for {Mon YYYY} are frozen: commission statement {CMS-…} is posted."
2. **Database:**
   - A `BEFORE INSERT/UPDATE` trigger checks the freeze immediately and locks the statement row, if one exists, with `FOR SHARE`.
   - A deferred constraint trigger (`DEFERRABLE INITIALLY DEFERRED`) **re-checks at commit**, again with `FOR SHARE`.

**Concurrency cases:**

| Case | Outcome |
|---|---|
| **Edit vs. statement approval, statement row exists** | Posting takes the row `FOR UPDATE` (`lockStatement`); the target trigger takes it `FOR SHARE`. The two serialize. If the edit locks first, the approval waits, the edit commits, then the statement posts, and the edit counts as made before the freeze. If the approval locks first, the edit waits, then sees POSTED and is refused. |
| **Statement created and posted while a target transaction is still open** | Creating and posting takes three other transactions (calculate, submit, approve by another user). The commit-time re-check sees POSTED and refuses the target change. |
| **Two creates for the same rep and month** | The unique (`repId`, `periodStart`) constraint lets one win; the other gets CONFLICT ("A target already exists for this month; edit it instead"). |
| **Two edits of one target** | The row is locked `FOR UPDATE`, and the optimistic check on `expectedUpdatedAt` refuses the second ("changed by someone else, reload"), so no update is lost. |
| **New target vs. rep deactivation** | The INSERT trigger locks the rep row `FOR SHARE` and requires `status = 'ACTIVE'`. A concurrent deactivation serializes with it. |

None of these needs a change to any Step 4 object. The targets triggers only **read and share-lock** `commission_statements`. A share lock briefly delays a concurrent draft recalculation or approval of the same statement; nothing else.

## 6. Permission matrix

The default roles come from `src/lib/permissions.ts`. Nothing is added or changed.

| Action | Requirement | Super Admin | Admin | Manager | Sales Manager | Accountant | Sales Rep (self-service) | Data Entry |
|---|---|---|---|---|---|---|---|---|
| View targets and achievement, drill-down | `sr:VIEW` (self-service scoped) | all reps | all reps | all reps | all reps | all reps | **own rep only** | — |
| Create a target | `sr:EDIT`; not self-service | ✔ | ✔ | ✔ | ✔ | ✘ (no `sr:EDIT`) | ✘ | ✘ |
| Edit a target (unfrozen) | `sr:EDIT`; not self-service | ✔ | ✔ | ✔ | ✔ | ✘ | ✘ | ✘ |
| Delete a target | — | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ |
| CSV export | `sr:EXPORT` (scoped) | ✔ | ✔ | ✔ | ✔ | ✔ | ✘ (role has no `sr:EXPORT`) | ✘ |
| Approve targets | none exists (T3b) | — | — | — | — | — | — | — |

- Custom roles follow their own grants.
- A self-service account never writes, even if its role were given `sr:EDIT`, because write routes are not `selfService`. This is the same pattern as the other Phase 5 write routes.
- No `dms_may_decide` or `ApprovalType` change.

## 7. Migration and database guard design

**Migration** `prisma/migrations/20261220000700_phase5_targets/migration.sql`: forward-only, after `20261220000600`. Existing migrations are not edited.

1. **Pre-check:** count rows that would violate the new checks. If there are any, raise `DMS_TARGET_MIGRATION: n existing target rows are not whole calendar months or have negative amounts`. Nothing is altered silently.
2. **Columns:**
   - `note TEXT NULL`;
   - `createdById TEXT NULL` (foreign key to `users`, restrict; null = a row from before Phase 5);
   - `createdAt TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP`;
   - `updatedById TEXT NULL` (foreign key to `users`, restrict);
   - `updatedAt TIMESTAMP(3) NULL`.
3. **Checks:**
   - `sales_targets_month_start`: `periodStart = date_trunc('month', periodStart)::date`.
   - `sales_targets_month_end`: `periodEnd = (date_trunc('month', periodStart) + interval '1 month - 1 day')::date`.
   - `sales_targets_amounts`: `salesTarget >= 0 AND collectionTarget >= 0`.
4. **`dms_sales_target_guard()`**, `BEFORE INSERT OR UPDATE OR DELETE … FOR EACH ROW`:
   - DELETE → `DMS_TARGET_IMMUTABLE: targets are never deleted; set the amount to zero`.
   - UPDATE → `repId`, `periodStart`, `periodEnd`, `createdById` and `createdAt` must not change (`DMS_TARGET_IMMUTABLE`).
   - INSERT → lock the rep row `FOR SHARE`; the rep must be ACTIVE (`DMS_TARGET_REP_INACTIVE`).
   - INSERT and UPDATE → the freeze check with `FOR SHARE` on the statement row (`DMS_TARGET_FROZEN`).
5. **`dms_sales_target_freeze_commit()`**: `CONSTRAINT TRIGGER AFTER INSERT OR UPDATE … DEFERRABLE INITIALLY DEFERRED FOR EACH ROW`. It repeats the freeze check at commit.
6. **`dms_no_truncate`** trigger on `sales_targets`.
7. **No change** to `commission_statements`, its triggers, functions or any other existing object.

**Other changes:**
- **Prisma:** `SalesTarget` gains `note`, `createdById` / `createdBy`, `createdAt`, `updatedById` / `updatedBy`, `updatedAt`. The schema diff after migration must be empty.
- **`handler.ts`:** the regex gains `TARGET_FROZEN | TARGET_REP_INACTIVE` (→ 422 business rule). `DMS_TARGET_IMMUTABLE` → CONFLICT.

**Testing and rollout:**
- Scratch DBs only:
  - clean install (migrate deploy, seed ×2, `db:verify`);
  - upgrade from the Step 4 state, with a valid legacy row inserted before the migration;
  - a violating legacy row, which must stop the migration with `DMS_TARGET_MIGRATION`.
  All scratch DBs are dropped afterwards.
- The **development DB is not reset or modified** by the agent. No production migration.
- Rollback: restore from backup (Phase 4 procedure).

## 8. API, UI, CSV export and reporting scope

**API** (via `handler`; writes carry idempotency keys; strict Zod schemas that reject unknown fields):

| Method and route | Permission | Input / output |
|---|---|---|
| `GET /api/v1/targets` | `sr:VIEW`, selfService | Query: `month` or `from`/`to` (YYYY-MM; ≤ 24 months per request, U5), `repId`, `repType`, `areaId`, `supervisorId`, `status` (active/inactive rep), paging. Returns one row per rep in scope: targets, SA, CA, %, variance, `frozen`, `statementNo`, `updatedAt`. |
| `POST /api/v1/targets` | `sr:EDIT`, idempotent | `repId`, `month`, `salesTarget`, `collectionTarget`, `note?` |
| `GET /api/v1/targets/[id]` | `sr:VIEW`, selfService | One target, with audit summary (created by/at, updated by/at). |
| `PATCH /api/v1/targets/[id]` | `sr:EDIT`, idempotent | `salesTarget?`, `collectionTarget?`, `note?`, `expectedUpdatedAt` (required) |
| `GET /api/v1/targets/detail` | `sr:VIEW`, selfService | `repId`, `month` → the drill-down lines: invoices (+N), invoice reversals (−N), returns (−total), allocations (+), collection reversals (−), each with document number and date. |
| `GET /api/v1/targets/export` | `sr:EXPORT`, selfService-scoped | The same filters as the list. CSV through `csvResponse` (injection-safe `csvCell`, UTF-8 BOM). |

Rules for the routes:
- Money is accepted as a string with ≤ 2 decimals and ≥ 0. Floats are refused.
- Scoped requests for another rep return 404 (by id) or nothing (in lists and exports).

**UI** (purple and white; every button works):
- **`src/lib/nav.ts`:** "Targets" → `/sr/targets` (module `sr`, selfService), after "Commission".
- **`/sr/targets`:**
  - month picker (default: the current month) and filters (rep type, area, supervisor, active/inactive);
  - table: rep, type, then target / achieved / % / variance for sales and for collections, a frozen badge with the statement number, and actions;
  - totals row; "Export CSV" button (with `sr:EXPORT`).
- **Dialogs:**
  - "Set target": active reps without a target that month; not offered for frozen months.
  - "Edit target": hidden for frozen months, with the reason shown.
  - Shown only with `sr:EDIT`.
  - On a conflict, the user sees "changed by someone else, reload".
- **Drill-down drawer:** the lines behind each figure, linking to the invoice, return and receipt pages.
- **Rep detail `/sr/[id]`:** a "Targets" tab with the last 12 months.
- **Self-service:** the same page, own rep only, read-only, mobile-friendly; no export (role has no `sr:EXPORT`).

**Reporting scope:**
- One function, `targetAchievementReport(q, scope)`, feeds the page, the API and the CSV.
- Step 8 (Reports menu, XLSX, PDF) and Step 9 (dashboard widget) will call it. Nothing is duplicated, and neither is built now (T12).

**CSV columns:** month, rep code, rep name, type, area, supervisor, sales target, sales achieved, sales %, sales variance, collection target, collection achieved, collection %, collection variance, frozen, statement no.
- Money is written as plain decimals.
- Percent is written as a number with 2 decimals, or `—`.
- The header row is followed by data rows only; totals are shown on screen.

## 9. Shared query layer (T13) — design under the §2.1 restrictions

- **New `src/server/modules/sr/posted-activity.ts`:**
  - `allocationRows(db, { repId, to })`: the existing allocation SQL from `sourceEvents()`, **text unchanged**;
  - `returnRows(db, { repId, to })`: the existing return SQL, **text unchanged**;
  - `invoiceRows(db, { repId, from, to })`: new, used **only by targets**. It returns posted and reversed invoices with N and reversal date.
- **`commission.ts` `sourceEvents()`** calls the first two functions and builds the same `SourceEvent` objects (keys `A:` / `X:` / `R:`, amounts, refund, order) as today. Nothing else in `commission.ts` changes.
- **Targets** use `allocationRows` and `returnRows` (plus `invoiceRows`), with a lower date bound, and map them by month (§4).
- **Proof:**
  1. Before refactoring, a snapshot test records the `computeStatement` output (lines, events, `missingRuleDates`) on the Step 4 integration fixtures, the §4.1 case and the G2 fixtures.
  2. After the move, the output must be byte-identical.
  3. All existing commission unit and integration tests pass unchanged, and `db:verify` is 36/36 (then 38/38 with the new checks).
- **Any difference → stop and report it to the owner** (§2.1).

## 10. Audit requirements

- **CREATE:** `audit` entry with entity `SalesTarget`, target id, after = { repId, month, salesTarget, collectionTarget, note }, actor, server time, request id.
- **UPDATE:** before and after (amounts, note).
- **EXPORT:** see U3.
- **Refused frozen edits:** no audit record (T14).
- Audit rows are immutable (existing protections unchanged).

## 11. `db:verify` additions (36 → 38)

1. **Target shape:** every row is a whole calendar month with amounts ≥ 0 and an existing rep.
2. **Freeze protection present:** the guard trigger, the deferred commit trigger and `dms_no_truncate` exist and are enabled on `sales_targets`.

A timestamp comparison between audit rows and statement posting was considered and **not** used. PostgreSQL `now()` is the transaction start time, so an edit legitimately committed just before a posting could be reported falsely.

## 12. Tests and acceptance criteria

**Unit (`tests/unit/target-calc.test.ts`):**
- the formulas of §4.2–4.4;
- Examples 1–5 and R-A to R-E;
- Asia/Dhaka month edges (last day / first day);
- target 0 → `—`; target not set → `—`;
- negative achievement;
- half-up rounding (e.g. 66.665 → 66.67);
- returns do not change CA;
- the same fixtures run through commission events agree on the shared definitions.

**Integration (real PostgreSQL):**
1. **Permissions:** every role in §6, plus a custom role without `sr`. The Accountant's create and edit are refused (403). Self-service: list, get, detail and export are scoped; another rep's id → 404; any write → 403.
2. **Freeze:**
   - no statement / DRAFT / SUBMITTED → editable;
   - POSTED (including a ৳0 statement) → refused in the service and by direct SQL (UPDATE, INSERT);
   - rejected → DRAFT → editable;
   - DELETE and TRUNCATE are always refused.
3. **Immutability:** `repId`, month and created fields cannot be changed (API and direct SQL).
4. **Inactive rep:** a new target is refused (service and SQL); history is listed.
5. **Concurrency** (two connections): edit vs. approval in both orders; the commit-time re-check; two creates; two edits (optimistic conflict); create vs. rep deactivation.
6. **Achievement:**
   - §4.1, Examples 1–5, R-A to R-E;
   - DSR rep;
   - Walk-in and customers without a rep are excluded;
   - drafts, cancelled documents and pending field collections are excluded;
   - reassignment changes nothing.
7. **T13:** snapshot equality (§9); all existing commission tests unchanged.
8. **Audit:** CREATE and UPDATE rows with before and after; refused edits leave no row.
9. **CSV:** injection-safe cells; scoped content; `sr:EXPORT` required.
10. **Migration:** checks and triggers present; the legacy-row pre-check; `db:verify` 38/38.

**E2E (`tests/e2e/phase5.spec.ts`, added; the existing 52 unchanged):**
- The Admin sets a target, posts an invoice and a collection, sees achievement and %, and edits the target.
- After the commission statement is approved by a second user, editing is disabled and the API refuses it.
- NASIR (self-service) sees only his own row, with no edit or export buttons.
- SALMA (Accountant) can view and export, but not set.
- The CSV download works.

**Acceptance criteria:**
1. Achievement reproduces exactly from posted data with the shared definitions (plan §16 item 6), including T1 and T2.
2. Step 4 results are unchanged (§2.1).
3. The freeze holds in the service, at the immediate database check and at the commit-time re-check.
4. Security: no IDOR; no delete; no truncate; strict input validation; injection-safe CSV.
5. All Phase 1–5 tests pass, and none are skipped, weakened or deleted.
6. Clean, lint and build pass; `db:verify` 38/38 (clean and upgrade); `npm audit` shows no high or critical issues; secret scan is clean; CI green on both jobs.
7. Docs updated. Commit on `phase-5` only; PR #4 stays Draft.

## 13. Conflicts with the approved Phase 5 plan or the Step 4 implementation

| # | Point | Assessment |
|---|---|---|
| K1 | B8 says "**posted** collections allocated in the month". Under T2, a collection that is later reversed (status `REVERSED`) still counts in its original month and counts negatively in the reversal month. | **No conflict.** T2 is the owner's decision for reversals. This document records T2 as the refinement of B8. It is also exactly how Step 4 commission treats them (`A:` / `X:` events). |
| K2 | `PHASE5_PLAN.md` §5 names the migration `…000300_phase5_targets`. | Numbering only: it becomes `20261220000700_phase5_targets` (after Step 4's `000600`). |
| K3 | `PHASE5_PLAN.md` §4 M4 mentions a dashboard widget. | **No conflict.** T12 keeps it in Step 9, as §15 already plans. |
| K4 | The T13 refactor touches approved `commission.ts`. | Allowed by T13 only under §2.1. Designed as a verbatim move with equality proof (§9). Stop on any difference. |
| K5 | The freeze needs to see statement posting. | **No Step 4 change.** Implemented entirely by triggers on `sales_targets` that read and share-lock `commission_statements`. |
| K6 | The Accountant cannot set targets (T3). | Consistent with the existing grants. Noted only so it is not a surprise. |
| K7 | My earlier draft proposed a ±24-month limit on which months may receive a target. | **Removed**, because T6 allows any unfrozen month. Only the list/export request range is capped (U5). |

No other conflict was found.

## 14. Remaining points for owner confirmation (not implemented until confirmed)

| # | Question | Options | Recommendation |
|---|---|---|---|
| **U1** | **Back-dated documents.** "In the month" uses the document date (invoice date, return date, allocation date, reversal journal date). That is the date commission uses, but not the moment it was entered. A document dated back into an already completed month (e.g. R-E, or a return dated 27-02 entered on 03-03) changes that month's achievement, even after the month is frozen. Commission avoids this with a clawback line in the next open statement; targets have no such mechanism. | (a) Keep document dates. Completed months are protected only where the Phase 4 accounting period lock forbids back-dating. (b) Count any document dated in a month whose statement is already posted in the first unfrozen month instead (mirrors commission's clawback; a new rule). | **(a)**: no new rule, the same dates as commission, and the period lock is the existing control. If the owner reads T2's "completed months unchanged" as also covering back-dated documents, choose (b). |
| **U2** | **Negative achievement** (R-A: −4,000, −50.00 %). | (a) Show as calculated, including a negative %. (b) Floor at 0 (a new rule; totals would no longer reconcile to the drill-down). | **(a).** |
| **U3** | **Audit of CSV exports.** `PHASE5_PLAN.md` M5 says "every export audited" (Step 8), but the existing Phase 3 CSV exports are not audited. | (a) Write an `EXPORT` audit entry (filters and row count, no data). (b) Like the existing CSVs, no audit until Step 8. | **(a)**, following M5. |
| **U4** | **Editing an existing unfrozen target of a rep who has since become inactive.** T8 covers only new targets. | (a) Allowed (T9: authorized users may edit before the freeze). (b) Refused. | **(a).** |
| **U5** | **Request range cap** for the list and CSV (technical, for performance; it does not limit which months may hold targets). | ≤ 24 months per request, or another value. | **24 months.** |

## 15. Implementation sequence (after explicit authorization only)

1. Snapshot the commission outputs (§9 step 1), then the shared query layer and the `commission.ts` switch-over. Prove equality; stop and report on any difference.
2. Migration `20261220000700_phase5_targets` and the Prisma model; scratch-DB clean install and upgrade tests.
3. `target-calc.ts` and unit tests.
4. `sr/targets` service, validation, API routes, `handler.ts` codes, CSV export.
5. UI: nav, Targets page, dialogs, drill-down, rep-detail tab, self-service view.
6. Integration tests, the `db:verify` checks (36 → 38), E2E.
7. Docs: `DEVELOPMENT.md` Step 5 row; `docs/DATABASE.md` §12 row; `docs/PHASE5_PLAN.md` as-built notes, recording T1–T15 and U1–U5.
8. Full verification. Commit on `phase-5`, push, both CI jobs green; PR #4 stays Draft. Report, then stop for owner review. No Step 6.
