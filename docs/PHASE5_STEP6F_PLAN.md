# Phase 5 Step 6f — E2E, full regression, security scan, dependency audit, Step 6 documentation: plan

> **Status:** PLAN — written 22-12-2026 at the owner's request ("Write Step 6f plan"). **Implementation not yet authorized.** No code, test, dependency or configuration change has been made for 6f. Branch `phase-5` at `0c59dd0` when written (CI on `0c59dd0`: both jobs succeeded).
>
> **Steps 6a–6e are complete and approved** (6e approved 22-12-2026). 6f adds no feature and no business rule; it closes Step 6.
>
> **Parent plan:** `docs/PHASE5_STEP6_PLAN.md` §12 (E2E row), §13.2 (risk "a read path missed by masking"), §10.4 (Q4 documentation), §14 row 6f ("E2E, full regression, security scan, `npm audit`, docs (DEVELOPMENT.md, DATABASE.md §12, WORKFLOWS, PHASE5_PLAN as-built), PR #4 progress row"). Tags: **[S·] [P·] [Q·] [C·] [OD-1…14]** = owner approved; **[RECOMMENDED]** = a technical way of carrying out an approved item, adding no business rule; **[OWNER DECISION OD-·]** = §9, needs the owner's answer.

---

## 1. Scope

1. **E2E (Playwright)** for staff and salary — the scenarios of parent §12, plus the 6e reports and payslip (§3).
2. **Endpoint walk** — every `GET` API route called as Manager and as Sales Manager on salary test data; no salary identity or document data in any response (parent §13.2 mitigation) (§4).
3. **Full regression and database verification**, including a clean install and an upgrade from the approved Step 5 state to the Step 6 head on scratch databases (§5).
4. **Security scan** of the whole Step 6 diff (§6).
5. **`npm audit`** — a new advisory found while writing this plan (§7; OD-15).
6. **Documentation** — DEVELOPMENT.md Step 6 security notes, DATABASE.md §12 check, WORKFLOWS (new staff and salary section), PHASE5_PLAN as-built for M7, and the PR #4 progress row (§8).

**Out of scope:** showing the Phase 5 menus (`DELIVERED_PHASE` stays 4 until Step 9); messaging (Step 7); PDF payslips and the general Reports module (Step 8); any change to an approved rule; any migration (none is expected; if one is found to be needed, work stops and the owner is asked).

---

## 2. Starting point (checked 22-12-2026)

| Item | State |
|---|---|
| Tests | unit + integration **740 / 740** (65 files); E2E **54 / 54** (no staff / salary scenario yet) |
| `db:verify` | 47 / 47; migrations 36 in order, existing unchanged |
| E2E users | `superadmin` (Super Admin), `salma` (Accountant), `rina` (Data Entry Operator), `nasir` (SR) — created by the phase 1–5 specs |
| Menus | Staff section (with Employees and Salary, OD-14) hidden while `DELIVERED_PHASE` = 4; pages reached by URL |
| `npm audit` | **2 high** — GHSA-f763-mv98-7rv9 in `mysql2` ≤ 3.24.6, a dependency of the Prisma **CLI** 7.10.1 (devDependency; not used by the app, which uses PostgreSQL through `@prisma/adapter-pg`). 0 at the 6c audit (21-12-2026): the advisory is new. Fixed in `mysql2` 3.27.0 |
| PR #4 | Draft, open, unmerged; progress row "6 — Staff and salary: not started" (out of date) |

---

## 3. E2E — `tests/e2e/phase5-salary.spec.ts` (new file, runs after `phase5.spec.ts`)

**Dates [RECOMMENDED]:** the salary month is the **previous calendar month in Asia/Dhaka, computed when the test runs** (approval needs the month to have ended, P7; payments are dated from the month's last day to today). No fixed date, so the spec does not go stale (the Phase 3 fixed-date problem of 21-12-2026). Known limit: in July the previous month (June) falls in the year before the E2E database's financial year; the spec then fails with a clear message rather than skip. This is test-only and does not touch any rule.

**Users [RECOMMENDED]:** the existing E2E users where their role fits; a Manager, a Sales Manager and an Admin created through `/users` in the spec where none exists. Synthetic names only.

| # | Scenario | Checks |
|---|---|---|
| E1 | Manager creates employee "E2E Staff A" with a department; tries to make it inactive without an exit date | Error "Set the exit date…" shown (P2); employee stays active |
| E2 | Accountant adds structures (gross + one allowance + one deduction) for two employees; generates and submits the previous month's sheet | Sheet `SUBMITTED`; net = gross + allowances − deductions |
| E3 | Admin (not a maker) approves on `/salary/approvals` | Sheet `POSTED`; journal number shown; Approve hidden / refused for the Accountant (maker, S7) |
| E4 | Accountant records a partial payment and a full payment | Unpaid figures update on `/salary/[id]`; payment page shows the reference |
| E5 | Threshold set below one payment; the recorder opens that payment | Only "Request reversal" is offered (P5, Q1); another user (Admin) reverses a payment at or below the threshold with a reason → line unpaid again |
| E6 | Payslip from `/salary/[id]` | Opens `/salary/payslips/[lineId]`; shows gross, components, net, payments; Print button present; no NID text |
| E7 | Sheet print | `/salary/[id]/print` opens for a `salary:PRINT` holder; a custom `salary:VIEW`-only user gets "Access denied" (covers the 6e page-level check) |
| E8 | Salary reports | `/salary/reports`: SR1 total equals the 2410 balance line; Export CSV downloads (non-empty, `text/csv`) |
| E9 | Manager's cash ledger | `/accounting/statements/cashbook` for the cash account: one `Salary — restricted` row per payment date, no employee name, no `SLP-` number; closing balance equals the Accountant's view |
| E10 | Manager's audit log | Salary entries show `Salary — restricted` as the record; no sheet / payment number |
| E11 | Sales Manager, Data Entry (`rina`) and SR (`nasir`) | `/salary`, `/salary/reports`, `/salary/payslips/[lineId]` → "Access denied"; Staff menu not in the sidebar |

---

## 4. Endpoint walk — `tests/integration/phase5-salary-endpoint-walk.test.ts` (new)

Parent §13.2 lists "an endpoint-walk test as Manager and Sales Manager" as the mitigation for the highest Step 6 risk (a read path missed by masking). 6e tested each known path; this test covers the paths nobody listed.

- Uses the 6e fixture (`tests/salary-6e-fixture.ts`: sheets, payments, a reversal, legacy NID / salary values).
- Finds **every** `route.ts` under `src/app/api/v1` that exports `GET` (126 today) by scanning the file tree, so a route added later is walked automatically.
- Calls each as **Manager** and as **Sales Manager**; dynamic segments are filled from the fixture (salary sheet / line / payment ids, and the ids of the fixture's other records), with `format=csv` as well where the route accepts it.
- **Passes** when every response is either refused (401 / 403 / 404 / 422) or contains none of: employee names and codes of the salary lines, employee ids, sheet / payment / reversal numbers and ids, salary journal entry numbers and ids, the payment reference, the legacy NID / salary values.
- Prints, for review, the list of routes that answered 200 (no data).
- A route that cannot be called without data the fixture does not have is listed by name and covered by an explicit case; none is silently skipped.

---

## 5. Full regression and database verification

| Check | Command / method |
|---|---|
| Typecheck, lint, build | `npx tsc --noEmit`, `npm run lint`, `npm run build` |
| Unit + integration | `npx vitest run` (all; nothing skipped) |
| E2E | `npm run test:e2e -- --trace off` (all phases + the new spec) |
| Ledger checks | `npm run db:verify` on the test, E2E and scratch databases (47) |
| Migrations | `npm run db:check-migrations` (36, existing unchanged) |
| **Clean install** (scratch DB) | `prisma migrate deploy`, `migrate status`, schema diff empty, seed twice, `db:verify` |
| **Upgrade from Step 5** (scratch DB) | checkout of `48930cb` (approved Step 5): migrate + seed + representative data (incl. synthetic legacy `nid` / `salary` and an inactive employee without exit date); then the Step 6 head: migrate deploy, seed twice, `db:verify`; row counts and 6100 / 2400 balances unchanged; legacy values unchanged and never printed (output captured and searched) |
| Scratch databases | created for this check only and dropped afterwards; the development database is not touched |

---

## 6. Security scan (whole Step 6 diff, `48930cb..HEAD`)

- **Secrets:** pattern scan for keys, tokens, passwords, connection strings, private keys; no `.env` or credential file tracked.
- **Authorization:** every new route and page under `salary`, `staff`, `employees` has a permission check (`handler({ permission })` / `pageAccess`) — listed route by route; SR self-service refused by default.
- **SQL:** every `$queryRaw` / `$executeRaw` in Step 6 code uses tagged templates (parameters), no `Unsafe` with user input.
- **Data minimisation:** S13 source scan (unchanged rule); no `nid` / legacy salary in any select, export or log; audit payloads carry numbers and counts only.
- **CSV:** every export goes through `csvResponse` (formula-injection neutralised, BOM).
- **Masking:** the endpoint walk (§4) and the 6e tests.
- **Repository:** stays public; no real customer or employee data; test data synthetic.

---

## 7. Dependency audit

`npm audit` (22-12-2026): **2 high**, one advisory — GHSA-f763-mv98-7rv9, SQL injection in `mysql2` ≤ 3.24.6 under the MySQL server mode `NO_BACKSLASH_ESCAPES`. Path: `prisma@7.10.1` (CLI, devDependency) → `mysql2@3.24.4`. The application never loads it (PostgreSQL only; runtime uses `@prisma/client` with `@prisma/adapter-pg`). npm's own fix (`npm audit fix --force`) downgrades Prisma to 6.19.3 — a breaking change, not acceptable. Options in OD-15.

---

## 8. Documentation

| Document | Change |
|---|---|
| DEVELOPMENT.md | Row *6f*; a **"Step 6 security notes"** section (parent §10.4 names it): salary permission model (B2, P5-Q19), maker-checker rules (S7, S10, S10b, P1, P5, Q1, Q3), masking and the **accepted residual risk Q4**, S13 legacy fields, export audit, the OD-5 restriction lifted on 6f approval (OD-14) with menus still hidden until Step 9; decisions-log row; Step 6 test results |
| docs/DATABASE.md §12 | Check that every Step 6 migration and the masking paragraph are present and current (expected: no change, or wording only) |
| docs/WORKFLOWS.md | New **§10 Staff and salary**: employee profile and exit date; structures; monthly sheet (generate → edit → submit → approve = post); payments and Pay sheet; reversals and thresholds; payslip and reports; who may do what |
| docs/PHASE5_PLAN.md | As-built note on **M7** pointing to the Step 6 plans and listing what was built, and the accounts actually used (2410, 6100) |
| PR #4 description | Row "6 — Staff and salary" → the sub-steps 6a–6f with commits and approval dates; stays Draft |

---

## 9. Owner decisions

| # | Question | Options | Recommendation |
|---|---|---|---|
| **OD-15** | **`mysql2` advisory** (§7). | (a) npm `overrides.mysql2 = "3.27.0"` — the same approach used for `effect` in Phase 4 (`overrides.effect`, decisions log 16-12-2026); Prisma CLI commands (`generate`, `migrate deploy`, `migrate status`, `migrate diff`, seed) are re-run on a scratch database to prove the CLI still works; if any fails, the override is dropped and the owner is asked again. (b) Accept and document as a dev-only risk until Prisma updates. (c) Downgrade Prisma (npm's suggestion) — breaking; not recommended. | **(a)**, with the CLI check; result `npm audit` 0 |
| **OD-16** | **PR #4 description edit.** The parent plan lists the progress row; editing the PR body is an outward change on GitHub. | (a) Update the Step 6 row (and nothing else in the body) when 6f is pushed. (b) Leave the PR body unchanged. | **(a)** |

No other decision is needed: everything else in this plan carries out approved items.

---

## 10. Implementation order

1. OD-15 (dependency) and its CLI check; `npm audit`.
2. Endpoint walk (§4); fix only what it finds, and stop to ask if a fix would change an approved rule.
3. E2E spec (§3).
4. Clean install and upgrade checks (§5); security scan (§6).
5. Docs (§8); full regression; commit, push, CI; PR row (OD-16); report; **stop for owner review (S15)**.

---

## 11. Risks

| Risk | Level | Mitigation |
|---|---|---|
| The endpoint walk finds a leak | Medium | Fixed in the shared masking layer, with a test; reported in the 6f report. A fix that needs a new rule stops for the owner |
| E2E depends on the date (previous month) | Low | Computed at run time; the July limit stated (§3) |
| The `mysql2` override breaks a Prisma CLI command | Low | Checked on a scratch DB before commit; dropped and reported if it does |
| Long E2E run time | Low | One new spec, serial, reusing the existing users |

---

## 12. Declarations

- No migration, schema, seed, permission, role or grant change is planned. The only dependency change is OD-15 (a), if approved.
- No owner decision of S1–S15, C1–C7, P1–P7, Q1–Q4 or OD-1–OD-14 is changed.
- No test is disabled, skipped or weakened.
- SMS stays log-only; no real SMS or e-mail; the development database is not touched; only scratch databases created for 6f are dropped.
- The repository stays public; PR #4 stays Draft; no merge; no push to `main`. Step 7 is not started without the owner's approval.
