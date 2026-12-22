# Phase 5 Step 10 — Final verification (all modules): plan

> **Status:** PLAN, 22-12-2026. **OD-36 (a) and OD-37 (a) accepted the same day ("Accept OD, design 10a").** 10a approved 22-12-2026 ("Approve 10a, start 10b"; docs/PHASE5_STEP10A_PLAN.md). **10b done, awaiting review (§10).** 10c has not started.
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
