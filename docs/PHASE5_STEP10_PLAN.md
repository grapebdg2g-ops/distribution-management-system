# Phase 5 Step 10 — Final verification (all modules): plan

> **Status:** PLAN, 22-12-2026. **OD-36 (a) and OD-37 (a) accepted the same day ("Accept OD, design 10a").** 10a is designed in docs/PHASE5_STEP10A_PLAN.md and awaits approval. No code is written and nothing of 10b or 10c has been run.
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

The counts in §3 – §5 (40 migrations, 57 checks) are those before 10a; with 10a as designed they become 42 and 58.

After each: CI green, then stop for the owner's review. After 10c Phase 5 is complete on the branch. **Marking PR #4 ready, merging and production deployment each need a separate approval.**

## 9. Risks

| Risk | Handling |
|---|---|
| The upgrade changes or refuses old data unexpectedly | Found on scratch copies only; work stops and the owner is told |
| `main` no longer builds (packages gone) | Its own lock file is used; if it fails, the reason is reported and nothing is replaced quietly |
| `gitleaks` cannot be downloaded here | Reported; a pattern scan of the history is run instead and named as weaker |
| A late fix breaks something else | Full regression is repeated on the final commit |
