# Phase 5 Step 10 — Final verification (all modules): plan

> **Status:** PLAN, 22-12-2026. **OD-36 (a) and OD-37 (a) accepted the same day ("Accept OD, design 10a").** 10a approved 22-12-2026 ("Approve 10a, start 10b"; docs/PHASE5_STEP10A_PLAN.md). 10b approved 22-12-2026 ("Approve 10b, start 10c"; §10). **10c approved 23-12-2026 with OD-40 (a) ("Approve 10c, fix OD-40"; §11). OD-40 approved the same day ("Approve, mark PR ready"; §11.3).** Step 10 is complete.
>
> **Parent plan:** `docs/PHASE5_PLAN.md` §9 (security), §11 (tests, upgrade), §12 (upgrade steps), §13 (docs), §15 row 10. Tags: **[P5-Q·]** = owner approved; **[RECOMMENDED]** = a technical way of carrying out an approved item; **[OWNER DECISION OD-·]** = §7.

---

## 1. Scope

1. Upgrade test: a filled Phase 4 database becomes Phase 5 (§3).
2. Fresh database, backup and restore, failed upgrade (§4).
3. Full regression on the final state (§5).
4. Security scan of the whole Phase 5 difference (§6).
5. Final review of Phase 5 against every owner decision; docs; PR #4 description (§8, 10c).

**Out of scope:** merging, marking PR #4 ready, production deployment or migration, choosing an SMS provider, Phase 6 (table-owner role separation, CSP / HSTS, attachments, raw reversals of Phase 2 – 3 entries).

**Rule for anything found:** a clear defect that needs no migration and changes no business rule is fixed with a test and reported. Anything that needs a migration, a permission or a rule stops that work and goes to the owner. No test is skipped or weakened.

---

## 2. State today

| Item | State |
|---|---|
| Branch | `phase-5` @ `6d2241c`, 101 commits after `main` @ `712fded`; `main` has not moved; GitHub reports no conflict |
| Migrations | 23 on `main`, 40 here: **17 new**, forward-only |
| Tests | vitest 881, E2E 86, scale 53, `db:verify` 57 checks; CI green |
| Upgrade checked so far | From the Step 5 commit (6f) and per step on scratch copies. **From a real Phase 4 database filled by its own application: not yet** |
| Existing restrictions | PR #4 Draft; SMS log-only everywhere |

---

## 3. Upgrade from Phase 4 (parent §11, §12)

Done on scratch databases only; `dms_dev` and the other existing databases are not touched.

1. Build `main` @ `712fded` in a separate folder in the scratchpad. Its own 42 E2E tests fill a scratch database with real Phase 4 documents.
2. Add, through the Phase 4 application, what those tests lack and what the Phase 5 migrations look at: an active and an inactive employee, an SR / DSR and a DSR, a customer with free-text area, a draft invoice, a pending approval, a locked period, an expense on 6100. **[RECOMMENDED]**
3. `db:verify` of Phase 4 (27 / 27), then `scripts/backup.sh`.
4. The documented steps exactly as a real upgrade: `migrate deploy` (23 → 40), `db:seed` twice, `db:verify` (57 / 57). Schema difference to `schema.prisma`: none.
5. **Compare every table** with the copy from before: no row lost, no amount, date or number changed. Each expected difference (new columns, new permissions and accounts, templates, stamped values) is listed; anything else is a defect.
6. **Reports before and after:** trial balance, profit and loss, balance sheet, dues, stock value: same figures.
7. **Attacks on the old data** by direct SQL: UPDATE, DELETE, TRUNCATE, forged approval, forged audit entry. All refused.
8. **Work on the upgraded database** in the browser: old users sign in; the draft invoice posts; the pending approval is decided; then one pass through each Phase 5 module (assignment, field collection, deposit, commission, target, salary, message, report with Excel and PDF). `db:verify` again.
9. **Refused upgrades:** the pre-checks of Steps 5, 6a and 7a stop the upgrade when old data does not fit (`DMS_TARGET_MIGRATION`, `DMS_SALARY_MIGRATION`, `DMS_MESSAGING_MIGRATION`). Each one is provoked once: clear message, no data changed, and the upgrade works after the correction or after a restore.

---

## 4. Fresh database, backup, restore

- Fresh: 40 migrations, seed twice, no schema difference, 57 / 57.
- Backup → restore round trip of a filled Phase 5 database: every table identical; guards, functions and the write-key hash present; a forged write still refused.
- **Failed upgrade:** one migration made to fail half-way in a scratch copy; `restore.sh` brings the Phase 4 backup back; the upgrade then succeeds. A Phase 4 backup restored with the Phase 5 scripts reaches 57 / 57.
- The worker is stopped and started during a waiting message: it is sent once (log-only).

---

## 5. Full regression

| Check | Expected |
|---|---|
| `tsc`, `eslint`, `next build`, `db:check-migrations` | Clean; 40 in order, the first 23 unchanged from `main` |
| vitest, all files | All pass |
| E2E, all files | All pass, including the 42 of Phase 4 |
| Phase 1 – 4 tests compared with `main` | **Every changed or removed assertion is listed with its reason** (approved decision); none weaker |
| Scale test | 53 / 53; times compared with 9b |
| `db:verify` | 57 / 57 on the fresh, upgraded, restored, E2E and scale databases |
| `npm audit`; a clean `npm ci` | 0; installs |
| CI on the final commit | Both jobs |

---

## 6. Security scan

| Area | How |
|---|---|
| Every API route and page | Permission declared or checked; walks with no session, no permission, and as an SR self-service login (existing tests), and the list compared with the routes in the code |
| Writes | Every changing route: CSRF, same origin, idempotency where money moves, maker ≠ checker in service **and** database |
| Database | Direct-SQL attacks on every Phase 5 table: insert posted, update, delete, truncate, forged approval, wrong key. **A table without a test is listed and gets one** (the check that would have found OD-35 earlier) |
| `canDecide` ↔ `dms_may_decide` | Compared for every approval type and role |
| Injection | Raw SQL, HTML output, CSV / Excel formulas, template placeholders, mail headers |
| Secrets | `gitleaks` over the whole history and working tree (public repository); no `.env`; synthetic data only |
| Dependencies | `npm audit`; every package added in Phase 5 with version and licence |
| Logs | No password, key, message text or full recipient in server, worker or audit output |

Known limits stay **open** and are named again: table-owner role, holder of login and write key, CSP / HSTS, Phase 2 – 3 raw reversals, PostgreSQL parameter logging until configured, client address without a reverse proxy.

---

## 7. Decisions for the owner

| ID | Question | Options | Recommendation |
|---|---|---|---|
| **OD-36** | **A wrong commission payment cannot be corrected.** A payment to the wrong SR / DSR, from the wrong account or with a wrong amount has no reversal: open item G7 since Step 4. The database refuses a raw reversal, and vouchers may not use Commission Payable. Every other payment in the system has a reversal | (a) Build it **before** the final verification, as its own sub-step 10a: a reversal document on the pattern of salary payments — with a reason; at or below the approval limit directly by another user than the one who recorded it, holding `sr:APPROVE` and `accounting:APPROVE`; above it by an approved request; money returns to the same account, Commission Payable rises again; the date follows D8 (today when the period is locked). Needs **one or two forward-only migrations**; a short design is shown to you before any code. (b) Move it to Phase 6 and name it as a known limit in README | **(a)** — it is real money, and the final verification should cover the final state |
| **OD-37** | **How the final verification is delivered** | (a) Two parts with your review between them: 10b upgrade, restore and regression; 10c security scan, decision review, docs and PR text. (b) All at once | **(a)** — a finding in 10b can be decided before the scan |

---

## 8. Sub-steps

| Step | Content |
|---|---|
| **10a** | Only with OD-36 (a): design, then after your approval migration, service, page, tests, a `db:verify` check |
| **10b** | §3, §4, §5; results in this file |
| **10c** | §6; review of all decisions (P5-Q1 – Q21, B, C, D, E, F, R, S, T, U, G, OD-1 – OD-37) against the code, each with file and test; docs (README upgrade steps and production notes, DATABASE, WORKFLOWS, DEVELOPMENT, parent plan "as built"); PR #4 description as a summary of the whole phase |

The counts in §3 – §5 (40 migrations, 57 checks) are those before 10a; with 10a they are 42 and 58.

After each: CI green, then stop for the owner's review. After 10c Phase 5 is complete on the branch. **Marking PR #4 ready, merging and production deployment each need a separate approval.**

## 9. Risks

| Risk | Handling |
|---|---|
| The upgrade changes or refuses old data unexpectedly | Found on scratch copies only; work stops and the owner is told |
| `main` no longer builds (packages gone) | Its own lock file is used; if it fails, the reason is reported and nothing is replaced quietly |
| `gitleaks` cannot be downloaded here | Reported; a pattern scan of the history is run instead and named as weaker |
| A late fix breaks something else | Full regression is repeated on the final commit |

---

## 10. Results of 10b (22-12-2026)

Everything ran on scratch databases, removed afterwards. `dms_dev` and the other existing databases were not touched.

### 10.1 Upgrade from Phase 4

`main` @ `712fded` was installed from its own lock file, built, and filled by its own 42 E2E tests (42 / 42; one fixed delivery date, 20-12-2026, had passed and was moved in the scratch copy; this branch already uses a relative date). Added through the Phase 4 services: a DSR, an inactive SR, three customers (two with free-text area), invoices with an SR and a DSR, a collection, a draft invoice, a pending below-cost approval, a pending journal voucher, an expense on 6100, and a lock through 31-10-2026. Phase 4 `db:verify`: 27 / 27.

| Check | Result |
|---|---|
| `migrate deploy` 23 → 42, seed twice, `db:verify` | Applied; second seed changes nothing; **58 / 58**; no schema difference |
| Every table compared with the copy from before | **No row lost, no amount, date or number changed.** The only changed old values: 6100 is now the system salary account (`isSystem`, `systemKey`). Added: 2 accounts, 7 permissions, 22 role grants, 13 number series, 6 message templates, 1 legacy marker for the inactive employee, new empty columns and tables |
| 15 reports before and after (trial balance, profit and loss, balance sheet, cash flow, cash position, dues, stock value, registers, cashbooks, supplier statements) | **0 differences** |
| Direct SQL on the old rows: UPDATE, DELETE, TRUNCATE on 19 tables; forged approval, forged audit entry, wrong key | All refused. `incomes` held no posted row here, so its UPDATE and DELETE are proven only by the test suite |
| Browser on the upgraded database | 49 / 49: four old users sign in with their old passwords, the draft posts, both pending approvals are decided, then all 46 Phase 5 tests; `db:verify` 58 / 58 |

### 10.2 Refused and broken upgrades

| Case | Result |
|---|---|
| Target row that is not a calendar month | Stops with `DMS_TARGET_MIGRATION` (30 of 42 applied) |
| 6100 inactive | Stops with `DMS_SALARY_MIGRATION` (32 of 42) |
| Old row in `sms_logs` | Stops with `DMS_MESSAGING_MIGRATION` (37 of 42) |
| A migration made to fail at its end | Stops; a second try is refused; `restore.sh` brings back the backup |

In each case the backup was restored, the cause corrected, and the upgrade then reached 58 / 58. The migrations before the refusing one stay applied, so the restore is needed (docs/DATABASE.md §11).

### 10.3 Fresh database, backup, restore, worker

- Fresh: 42 migrations, seed twice without change, no schema difference, 58 / 58.
- Backup and restore of the filled Phase 5 database: all 89 tables identical; functions, triggers and key hash identical (PostgreSQL writes one CHECK with other brackets, same meaning); a forged audit entry is refused, the application's writes are accepted; 58 / 58.
- Worker: a message queued while it was stopped waited, and was sent once after the start, also with two workers running. Log-only. SIGTERM stops it cleanly.

### 10.4 Defect found and fixed

**`scripts/restore.sh` ended with a failed check on a backup of an older version.** It applied the migrations but not the seed, so account 2410 and the new permissions were missing. The data was right, but the owner would have seen "FAIL" in an emergency. It now runs the seed in that case only; a backup of the current version is restored exactly as saved. New test `tests/integration/restore-script.test.ts`, which fails with the old script. No migration, permission or rule changed.

### 10.5 Phase 1 – 4 tests compared with `main`

No test file was deleted. Changed in existing files:

| File | Change | Reason |
|---|---|---|
| `auth.test.ts` | 46 → 48 accounts | B7 write-off account, Step 6 Salaries Payable |
| `verify-ledgers.test.ts` | 27 → 58 checks | Phase 5 checks |
| `customers.test.ts` | Exit date when an SR is made inactive | P2 (Step 6b) |
| `accounting-period.test.ts` | Waits for the event instead of 100 ms | Reliable on slow machines; same assertions |
| `phase3.spec.ts`, `phase4.spec.ts` | Shared sign-in; delivery date relative to today; footer "Phase 5" | Login limit, fixed date had passed, new phase |
| `helpers.ts` | Keeps the message templates in the wipe | Step 7 |
| `permissions.test.ts` | Only additions | Phase 5 permissions; Phase 1 – 4 grants compared with a frozen list |

None is weaker.

### 10.6 Regression

| Check | Result |
|---|---|
| vitest | **891 / 891** (84 files) |
| E2E | **88 / 88** |
| Scale test | **53 / 53** (it runs `db:verify` on its own large database) |
| `tsc`, `eslint`, build, clean `npm ci`, `npm audit` | Clean; 0 vulnerabilities |
| Migrations | 42 in order; the first 23 unchanged from `main` |
| CI on `04e5561` | Both jobs passed |

---

## 11. Results of 10c (22-12-2026)

No permission or business rule was added or changed. The one migration is that of OD-40 (§11.3), added after the review.

### 11.1 Security scan

| Area | Result |
|---|---|
| API routes | 209 route files. Every method declares its permission, except the sign-in, health and own-account routes, the company logo (any signed-in user) and four that check inside the handler (`accounting/reports/[report]`, `areas/options`, `sales/products`, `sr/options`). Existing walk: no session, no rights, SR self-service on every GET. **New:** every changing route refuses a request without the CSRF token, and an account without permission; the SR reaches only orders, new customers (a Phase 1 grant), own field collections and own notifications (`endpoint-refusals`) |
| Pages | **New:** every page in the file tree is opened over HTTP: without a session it leads to sign-in; Data Entry and the SR open only a fixed list (`e2e/phase5zzzzzz-pages`) |
| Writes | Same origin and CSRF in one place (`handler.ts`). Every posting, payment, reversal and decision needs an idempotency key. Without one: drafts, master data, imports before approval, reminders (duplicate keys and repeat window) and message retry (only from FAILED) |
| Database | **New:** `phase5-database-protection` lists every table: guarded against UPDATE, DELETE and TRUNCATE, or named with the reason why not; a table added later without protection fails it. **New:** `e2e/phase5zzzzzz-database-protection` attacks 23 Phase 5 tables on real documents: each column of each state, delete, truncate, forged copy. All refused except what is editable by design (current targets); OD-40 was found here and is closed. Tables that were empty there (`commission_offsets`, `salary_sheet_reversals`, `employee_p2_legacy_inactive`) are attacked in the integration tests; missing attacks were added |
| `canDecide` ↔ `dms_may_decide` | Equal for all 21 approval types and all roles. The test now fails if a type is not in its list |
| Injection | Raw SQL: fixed text or bound values only. No raw HTML output. CSV / Excel formulas and placeholders: existing tests. **New:** a line break in a mail subject adds no header; an address with a line break is refused |
| Secrets | `gitleaks`: no leak in the history or the tracked files; only `.env.example` is tracked; synthetic data only |
| Dependencies | `npm audit` 0. Added in Phase 5: nodemailer 10.6.10 (MIT-0), pdfkit 0.21.0 (MIT), write-excel-file 4.1.21 (MIT), @types/nodemailer 8.0.2 (MIT, development only); override mysql2 3.27.0 (MIT) |
| Logs | One defect (§11.2). Messaging errors and the worker name no address, text or secret |

### 11.2 Defects found and fixed

| Defect | Effect | Fix | Test |
|---|---|---|---|
| Prisma's validation error repeats the whole query, and unexpected errors were logged whole | Only if a programming error sent an invalid query: values such as a password hash or mobile number in the server's log. Never sent to the browser | `src/server/log.ts`: the log keeps what was wrong and the stack, not the values | `phase5-log-content` |
| A nonsense filter (unknown status, a day such as 99-99, the NUL character) ended in "An unexpected error occurred" (500) | Refused, nothing shown or changed, but logged as a server fault | Now "Check the filter values" (422), in `handler.ts` for every route | `phase5-bad-input` (every filter of every GET route) |

### 11.3 OD-40 — DECIDED (a) and carried out, 23-12-2026

**Found.** `salary_sheet_editors`, the list of a sheet's editors (S7), refused changes, deletes and truncation, but not an added row, although docs/PHASE5_STEP6_PLAN.md §4.3 says it cannot be bypassed. With the **database login** (no application route does this) someone could stop a person from approving an open sheet, or make `db:verify` report a posted sheet for good. It never let anyone approve, changed no amount and showed nothing.

**Decided** by the owner ("Approve 10c, fix OD-40"): (a), one small forward-only migration; not (b), wait for Phase 6.

**Built:** `20261222000700_phase5_salary_editor_guard`. An editor is recorded only in a transaction that carries the application's write key, only as the acting user, and only while the sheet is a draft.

- The option spoke of "only by the line, component and sheet guards". The application also records an editor directly when a sheet is recalculated or submitted (OD-2), so the write key is the test instead; this is what the Step 6 plan describes.
- As a result, plain SQL can no longer change the lines of a draft either, because each such change records its editor. The application works as before.
- No row and no permission changes. Applied to a filled copy: the list was identical before and after, the forged row was refused, `db:verify` passed.
- Tests: `phase5-salary-sheets` ("OD-40"), and `e2e/phase5zzzzzz-database-protection` no longer has an exception for this table.

### 11.4 Known limits, still open

1. The application's database role owns the tables, so it can switch a trigger off (Phase 6: separate roles).
2. Whoever holds both the database login and `DMS_DB_WRITE_KEY` can act as an entitled user (Phase 6).
3. No CSP and no HSTS header yet (Phase 6, at the HTTPS proxy).
4. The database accepts an unlinked reversal journal for Phase 2 – 3 documents; no application route does this (Phase 6). **Closed in Phase 6 Step 2.**
5. PostgreSQL must be set not to log query parameters; until then the server, the worker and `db:verify` warn.
6. The client address is right only behind a reverse proxy set up as in the README.
7. Accepted earlier: a day with one salary payment shows its amount as the total (Q4); refunds by journal voucher do not count in commission or targets (docs/PHASE5_PLAN.md §20).

### 11.5 Decisions compared with the code

Every decision was compared with the code and its tests; **no difference except OD-40, now closed**. Paths are under `src/server/modules/` unless they start with another folder; tests are in `tests/integration/` unless marked `unit/`, `e2e/` or `scale/`.

**Scope and policy**

| Decision | In short | Code | Tests |
|---|---|---|---|
| P5-Q1 | All of M1–M7, M10 built; credit limit (M8) and attachments (M9) not touched | `sales/service.ts` | `sales`, `phase5-database-protection` |
| P5-Q2 | DSR under one active SR; one level | `sr/service.ts` | `phase5-sr-management`, `e2e/phase5` |
| P5-Q3, B1 | Area list, `sr:EDIT`, no duplicate names | `sr/areas.ts` | `phase5-sr-management`, `e2e/phase5` |
| P5-Q4, B5 | One active rep (SR or DSR), reason, history | `sr/assignments.ts`, `…000200_phase5_sr_management` (migration) | `phase5-sr-management`, `e2e/phase5` |
| P5-Q5 | SR sees own customers only; never posts or approves | `sr/scope.ts`, `src/server/http/handler.ts` | `phase5-sr-management`, `endpoint-refusals`, `e2e/phase5zzzzzz-pages` |
| P5-Q6 | Net collected sales; the invoice's rep; no supervisor share; monthly; clawback; no overlap | `sr/commission.ts`, `src/lib/commission-calc.ts` | `phase5-commission`, `unit/commission-calc` |
| P5-Q7 | Shortage stays on 1250; write-off and offset need a second person | `sr/adjustments.ts` | `phase5-field-cash`, `phase5-adjustment-reversals` |
| P5-Q8 | Commission statement and salary sheet always by a second person, in service and database | `sr/commission.ts`, `salary/sheets.ts`, `…000600_phase5_commission` (migration), `…000900_phase5_staff_salary` (migration) | `phase5-commission`, `phase5-salary-sheets`, `phase5-salary-foundation` |
| P5-Q9 | 1250 and 2300 never through vouchers | `src/server/posting/accounts.ts`, `…000100_phase5_engine_rules` (migration) | `accounting-coa`, `phase4-db-guards`, `phase5-foundation` |
| P5-Q10 | Monthly amounts, sales and collection apart, frozen after posting | `sr/targets.ts`, `…000700_phase5_targets` (migration) | `phase5-targets`, `unit/target-calc` |
| P5-Q11 | One report service; older pages linked | `reports/service.ts` | `phase5-reports-sales`, `phase5-reports-balances`, `phase5-reports-sr`, `e2e/phase5zzz-reports` |
| P5-Q12 | No attachment code; the table stays empty | `prisma/schema.prisma` | `phase5-database-protection` |
| P5-Q13 | Audited libraries; Bangla in PDF | `src/server/reports/xlsx.ts`, `src/server/reports/pdf.ts` | `unit/report-writers` |
| P5-Q14 | Credit rule as in Phase 3 (no changed line since `main`) | `sales/service.ts` | `sales` |
| P5-Q15 | SMTP; SMS log-only everywhere | `messaging/drivers.ts`, `messaging/config.ts` | `phase5-messaging-outbox`, `unit/messaging` |
| P5-Q16 | Three events only; opt-out per channel; no duplicates | `messaging/events.ts`, `messaging/reminders.ts` | `phase5-messaging-events`, `e2e/phase5zz-messaging` |
| P5-Q17 | Separate worker; a posting never fails because of a message | `src/worker/main.ts`, `messaging/worker.ts` | `phase5-messaging-outbox`, `phase5-messaging-events` |
| P5-Q18, S13, C6 | No NID; no advance, attendance, tax or provident fund | `src/lib/legacy-omit.ts`, `staff/service.ts` | `phase5-salary-foundation`, `phase5-employee-profiles` |
| P5-Q19, B2 | Salary only for Admin and Accountant; no older grant changed (no removed line since `main`) | `src/lib/permissions.ts` | `unit/permissions`, `phase5-foundation` |
| P5-Q20 | Warning for both parameter-logging settings | `src/server/parameter-logging.ts` | `unit/parameter-logging`, `phase5-verify-field-cash` |
| P5-Q21, S15, C7 | Process: one draft PR, review and green CI after each step | DEVELOPMENT.md (decisions log) | — |

**SR / DSR and field cash**

| Decision | In short | Code | Tests |
|---|---|---|---|
| B3 | Both `sr:APPROVE` and `accounting:APPROVE`; new grants by the seed only | `src/lib/permissions.ts`, `approvals/service.ts` | `phase5-foundation`, `unit/permissions` |
| B4, S1 | Dr 6100 / Cr 2410 net, employee on each line; 2400 untouched | `salary/sheets.ts`, `src/server/posting/accounts.ts` | `phase5-salary-foundation`, `phase5-salary-sheets` |
| B6 | Invoice takes the customer's rep at posting; no manual rep | `sales/service.ts`, `…000200_phase5_sr_management` (migration) | `phase5-sr-management` |
| B7 | Account 6860 | `prisma/seed/index.ts` | `phase5-foundation` |
| B8 | Sales and collection achievement | `src/lib/target-calc.ts`, `sr/targets.ts` | `phase5-targets`, `phase5-dashboard` |
| C1 | Collection rep = assigned rep; each allocation counts for its invoice's rep | `sr/field-collections.ts`, `sr/commission.ts` | `phase5-field-cash`, `phase5-commission`, `phase5-targets` |
| C2 | The enterer never posts | `sr/field-collections.ts`, `…000300_phase5_field_cash` (migration) | `phase5-field-cash`, `e2e/phase5` |
| C3, D2 | Deposit reversal: both permissions, limit, never the poster directly | `sr/deposits.ts`, `…000300_phase5_field_cash` (migration) | `phase5-field-cash` |
| D1 | Posting blocked after a reassignment | `sr/field-collections.ts` | `phase5-field-cash` |
| D3 | Office collection: rep for reports only, journal as Phase 3 | `sales/collections.ts` | `phase5-field-cash` |
| E1, F1 | Reversal of a field collection; refused below zero cash | `sr/field-collections.ts`, `…000300_phase5_field_cash` (migration) | `phase5-field-cash` |
| E2 | Cancel a pending entry with a reason; final | `sr/field-collections.ts` | `phase5-field-cash` |
| O1 | The original poster may approve another user's request | `approvals/service.ts` | `phase5-field-cash`, `phase5-adjustment-reversals`, `phase5-salary-sheets` |
| R1 | Write-off and offset reversed by a separate document | `sr/adjustments.ts`, `…000500_phase5_sr_adjustment_reversals` (migration) | `phase5-adjustment-reversals`, `e2e/phase5` |

**Commission**

| Decision | In short | Code | Tests |
|---|---|---|---|
| G1, G2, G9 | Base max(0, min(A − F, N − C)); rounding half up | `src/lib/commission-calc.ts` | `unit/commission-calc`, `phase5-commission` |
| G3, G5 | Rate of the event's date; no rule = refused | `src/lib/commission-calc.ts`, `sr/commission.ts` | `unit/commission-calc`, `phase5-commission` |
| G4 | Month ended; in order; no posting in a locked period | `sr/commission.ts` | `phase5-commission` |
| G6 | Rules with `sr:EDIT`; a used rule is only ended | `sr/commission.ts`, `…000600_phase5_commission` (migration) | `phase5-commission` |
| G7 | `sr:POST` submits, another user approves; part payments | `sr/commission.ts` | `phase5-commission` |
| G8 | Allocation date stored | `sales/collections.ts`, `…000600_phase5_commission` (migration) | `phase5-commission` |

**Targets**

| Decision | In short | Code | Tests |
|---|---|---|---|
| T1, T2, U1, U2 | Goods value after discount; reversals in their own month; negative shown | `src/lib/target-calc.ts` | `unit/target-calc`, `phase5-targets` |
| T3, T3b, T11 | `sr:EDIT`; no second person; no import | `sr/targets.ts` | `phase5-targets` |
| T4 – T6, T14 | Editable until the statement is posted; never deleted; refusal not audited | `sr/targets.ts`, `…000700_phase5_targets` (migration) | `phase5-targets` |
| T7 – T9, U4 | Own targets only; none for an inactive rep; kept after reassignment | `sr/targets.ts`, `sr/scope.ts` | `phase5-targets` |
| T10, T15 | Zero target shows "—"; 2 decimals | `src/lib/target-calc.ts` | `unit/target-calc`, `phase5-targets` |
| T12, U3, U5 | CSV, audited; at most 24 months | `sr/targets.ts` | `phase5-targets` |
| T13 | Commission results unchanged by targets | `sr/posted-activity.ts` | `phase5-commission` |

**Staff and salary**

| Decision | In short | Code | Tests |
|---|---|---|---|
| S1-dept, S2, S4 | Department; named components; structure from the 1st of a month | `staff/service.ts`, `salary/structures.ts` | `phase5-employee-profiles`, `phase5-salary-foundation`, `phase5-salary-sheets` |
| S3, P7, C1 (salary) | Journal on the last day; approval from the next month's 1st | `salary/sheets.ts`, `src/lib/salary-calc.ts` | `unit/salary-calc`, `phase5-salary-foundation`, `phase5-salary-sheets` |
| S5 | Eligibility and "Not included" list | `salary/sheets.ts`, `src/lib/salary-calc.ts` | `unit/salary-calc`, `phase5-salary-sheets` |
| S5-pay, S6 | Part payments, one line, never above unpaid | `salary/payments.ts`, `…000900_phase5_staff_salary` (migration) | `phase5-salary-payments` |
| S7, P4 | No maker approves; approval and posting are one transaction | `salary/sheets.ts`, `…000900_phase5_staff_salary` (migration) | `phase5-salary-foundation`, `phase5-salary-sheets` |
| OD-40 | Editors recorded only by the application | `…000700_phase5_salary_editor_guard` (migration) | `phase5-salary-sheets`, `e2e/phase5zzzzzz-database-protection` |
| S8, P1, P3, C2 (salary) | Whole-sheet reversal; never after a payment | `salary/reversals.ts`, `…000100_phase5_salary_payment_sheet_lock` (migration) | `phase5-salary-sheets`, `phase5-salary-payments` |
| S9, S10, P5, Q1, Q3, C3 (salary) | Payment reversal: never by the recorder or the payee | `salary/payment-reversals.ts` | `phase5-salary-payments`, `phase5-salary-foundation` |
| S10b | Nobody approves or pays own salary | `salary/shared.ts`, `…000900_phase5_staff_salary` (migration) | `phase5-salary-foundation`, `phase5-salary-payments` |
| S11, P6, Q4, C4 | Masked in ledgers, exports, audit log and dashboard | `salary/masking.ts` | `phase5-salary-masking`, `phase5-salary-endpoint-walk`, `e2e/phase5z-salary` |
| S12, C5 | Expense category unchanged; both 6100 parts shown apart | `salary/reports.ts` | `phase5-salary-reports` |
| S14 | Payslip page, PDF later | `salary/payslip-pdf.ts` | `phase5-salary-reports`, `phase5-reports-salary-files` |
| P2, Q2 | Exit date for a deactivation; none invented | `staff/service.ts`, `…001000_phase5_employee_exit_date` (migration) | `phase5-employee-profiles` |
| OD-1, OD-2, OD-3 | Own-line user and sheet reversal; past submitters are makers; nobody left out | `salary/reversals.ts`, `salary/sheets.ts`, `…001100_phase5_salary_sheet_rules` (migration) | `phase5-salary-sheets` |
| OD-4, OD-6 | Zero lines; date-check list | `salary/sheets.ts` | `phase5-salary-sheets`, `unit/salary-calc` |
| OD-5, OD-8, OD-14 | Restriction lifted with 6f; masking in place | `salary/masking.ts`, `src/lib/nav.ts` | `phase5-salary-masking`, `phase5-dashboard` |
| OD-7 | The payee may ask, not decide | `salary/payment-reversals.ts` | `phase5-salary-payments` |
| OD-9, OD-10 | Pay sheet; unpaid list | `salary/payments.ts` | `phase5-salary-payments` |
| OD-11 | Salaries paid = operating cash flow | `accounting/statements.ts` | `phase5-salary-masking` |
| OD-12, OD-13 | Payslip scope; entity id hidden in the audit log | `salary/reports.ts`, `salary/masking.ts` | `phase5-salary-reports`, `phase5-salary-masking` |
| OD-15, OD-16 | `mysql2` 3.27.0 override; PR text | `package.json` | `npm audit` in CI |
| OD-17 | Client address from the right | `src/server/http/client-ip.ts` | `unit/client-ip`, `auth-client-ip` |

**Messaging**

| Decision | In short | Code | Tests |
|---|---|---|---|
| OD-18, OD-19 | nodemailer 10.6.10; no SMTP = no e-mail queued | `package.json`, `messaging/outbox.ts` | `phase5-messaging-outbox` |
| OD-20, OD-21 | "Logged only"; retry by `messaging:CREATE` | `messaging/log.ts`, `src/lib/messaging.ts` | `phase5-messaging-log`, `unit/messaging` |
| OD-22, OD-23, OD-24 | Invoice switches off; worker audit; low-stock recipients | `messaging/worker.ts`, `messaging/events.ts` | `phase5-messaging-outbox`, `phase5-messaging-events` |
| OD-32 | Opt-out checked again before sending | `messaging/worker.ts` | `phase5-messaging-outbox`, `phase5-verify-field-cash` |

**Reports, dashboard, final step**

| Decision | In short | Code | Tests |
|---|---|---|---|
| OD-25, OD-26 | write-excel-file 4.1.21, pdfkit 0.21.0, Hind Siliguri | `package.json`, `assets/fonts/hind-siliguri/HindSiliguri-Regular.ttf` | `unit/report-writers` |
| OD-27, OD-28 | Return on its own date; area of today | `reports/sales.ts`, `reports/balances.ts` | `phase5-reports-sales`, `phase5-reports-balances` |
| OD-29, OD-30 | Limits refuse, never cut; slow stock 90 days | `reports/service.ts`, `reports/stock.ts` | `phase5-reports-sales`, `phase5-reports-balances` |
| OD-31 | Six indexes | `…000300_phase5_document_indexes` (migration) | `scale/reports-scale` |
| OD-33, OD-34 | Company sales card; SR & DSR card by `sr:VIEW` | `dashboard/queries.ts` | `phase5-dashboard`, `e2e/phase5zzzz-menus` |
| OD-35 | No table without truncate protection | `…000400_phase5_no_truncate` (migration) | `phase5-database-protection`, `phase5-verify-field-cash` |
| OD-36, OD-38, OD-39 | Reversal of a commission payment | `sr/commission-reversals.ts`, `…000600_phase5_commission_payment_reversals` (migration) | `phase5-commission-payment-reversals`, `e2e/phase5zzzzz-commission-payments` |
| OD-37 | 10b, then 10c | this file, §10 and §11 | — |

### 11.6 Regression

| Check | Result |
|---|---|
| vitest | **900 / 900** (87 files); with OD-40 **901 / 901** |
| E2E | **92 / 92**; again with OD-40 |
| Scale test | **53 / 53**; again with OD-40 |
| `tsc`, `eslint`, build, `npm audit` | Clean; 0 vulnerabilities |
| `db:verify` on the E2E database | 58 / 58 |
| Migrations | 43 in order (one new: OD-40); the first 23 unchanged from `main` |
| CI on `c28a4c6` | Both jobs passed |
