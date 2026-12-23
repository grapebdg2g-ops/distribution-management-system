# Phase 6 — Hardening, attachments and going live: plan

> **Status:** OD-41 – OD-49 accepted as recommended (23-12-2026). **Steps 1 (§13), 2 (§14) and 2a (§15) approved 23-12-2026; OD-50 accepted as (a). Step 3 (§16) approved 23-12-2026. Step 4 (§17) approved 23-12-2026. Step 5 (§18) approved 23-12-2026. Step 6 (§19) approved 23-12-2026. Step 7 (§20) approved 23-12-2026.** Merged into `main` as `8f6b098` (23-12-2026). Going live: docs/PRODUCTION_PLAN.md; it needs the owner's separate approval. Branch `phase-6` from `main` @ `fad05b8`.
>
> Tags: **[RECOMMENDED]** = a technical way of carrying out an approved item; **[OD-·]** = needs the owner's decision.

---

## 1. Scope

| # | Item | Where it was put into Phase 6 |
|---|---|---|
| H1 | Separate database roles | Phase 4 final review; docs/PHASE5_PLAN.md §9.2 |
| H2 | No unlinked reversal of Phase 2 – 4 entries | docs/PHASE5_PLAN.md §9.2, §18.3 point 5 |
| H3 | Content-Security-Policy and HSTS | Phase 1; docs/PHASE4_PLAN.md §16 |
| H4 | Attachments and their backup | P5-Q12 |
| H5 | Performance | docs/PHASE1_PLAN.md §2, D14 |
| H6 | Off-site backup, restore drill, deployment guide | docs/PHASE1_PLAN.md §2 |

**Not in Phase 6:** the production deployment itself (separate approval); a real SMS provider (SMS stays log-only); new accounting rules; changes to the credit limit; NID; VAT return reports; several warehouses or currencies; bank reconciliation; sign-in with a second factor.

**Standing rules stay:** forward-only migrations; no existing migration edited; posted documents corrected only by reversal; no test skipped or weakened; no secrets in the public repository; `dms_dev` untouched; owner's review after every step.

---

## 2. State today

Checked on 23-12-2026 on throw-away copies of the E2E database, deleted afterwards.

| Checked | Result |
|---|---|
| `main` @ `fad05b8` | 43 migrations; vitest 901, E2E 92, scale 53, `db:verify` 58; CI green |
| Role that only reads and writes rows | Cannot switch off a trigger, replace a function, truncate, drop or create a table. `db:verify` and `pg_dump` work with it |
| **Found: roles alone are not enough** | Such a role may still create *temporary* tables, and PostgreSQL looks there first. With the write key and a temporary `salary_sheets`, the guard of OD-40 was fooled. All 126 database functions run without a fixed search path. See §3 |
| Unlinked reversal by plain SQL | **Accepted** for a customer collection, supplier payment, voucher and opening balance; the original could then be marked reversed. **Refused** for sale, purchase, both returns and stock adjustment (stock guard), commission statement and SR/DSR deposit. Not settled: income (refused, but by the approval rule for that entry), expense (no example in the data) |
| Backup | Database only. Uploaded files (today the company logo) are **not** in it |
| Content-Security-Policy | One page is built as static (Next.js's own "not found" page); 4 print pages contain a style block; 3 pages and the chart library use style attributes |
| `npm audit` | 0. Next.js 16.5.3 is available (16.5.1 in use) |

No Critical or High issue is known. The temporary-table route gives nothing new today, because the application's role owns the tables and can already do more; it matters once the roles are separate.

---

## 3. Step 1 — Database roles (H1)

**Goal:** someone who gets the application's database login can no longer switch the protection off.

1. **Two roles.** The *owner* role runs migrations, the seed, key registration and restore. The *application* role runs the web server, the worker, `db:verify` and backups, and only reads and writes rows.
2. **Two settings.** `DATABASE_URL` is the application role. New: `DATABASE_OWNER_URL`, used only by the commands above and **not needed in the running server's environment**. **[RECOMMENDED]**
3. **`npm run db:grant`** (new, repeatable) gives the application role exactly its rights and removes the right to create temporary tables. It runs after a migration and after a restore, because a restore rebuilds the schema.
4. **Narrow rights:** DELETE only on tables where the application really deletes (drafts, sessions and similar). Never on the audit log, journal, stock movements or approvals.
5. **One migration:** every database function gets a fixed search path in which temporary tables come last. No rule and no row changes.
6. **`db:verify`** gets a check: the role in use owns nothing, cannot create temporary tables, and every function has the fixed path. (58 → 59 checks.)
7. **Tests** run the application as the application role, in integration tests, E2E and CI. Tests that prepare damaged data on purpose use the owner role for that part only.

**What this does not close.** docs/PHASE5_PLAN.md §9.2 says the role separation also closes the case of someone holding **both** the application's login **and** `DMS_DB_WRITE_KEY`. That is not right: such a person can still act as an entitled user, as the application itself does. The workflow rules and the fixed history still bind them. This stays a documented limit (**[OD-42]**).

---

## 4. Step 2 — No unlinked reversals (H2)

**Gap:** with plain SQL, a reversal journal can be added for a collection, supplier payment, voucher or opening balance without its document being reversed. The ledger and the document then disagree. No application route does this.

- One migration: a check at commit, as for the Phase 5 documents (`20261220000500`). A reversal of a Phase 2 – 4 entry is accepted only when its own document is reversed by it in the same transaction. All sources are covered, also those the stock guard refuses today.
- The migration looks at the existing data first. If it finds an unlinked reversal, it stops with a clear message and changes nothing. **[OD-43]**
- `db:verify` gets a check for the same rule (59 → 60).
- If a document has no field that shows which entry reversed it, the check compares document status, entry and date; no new column is planned. If one turns out to be needed, work stops and the owner is asked.

---

## 5. Step 3 — Browser protection (H3)

- **Content-Security-Policy** with a new random value for every page: only the application's own scripts run, nothing is loaded from other sites, and no other site can show the application in a frame.
- **One exception [OD-44]:** style *attributes* stay allowed, because the charts and progress bars need them. Scripts get no exception.
- **HSTS** tells browsers to use HTTPS only. The application sends it in production. It starts with one day and is raised to one year after the first weeks, because a browser that has seen it cannot be told to go back to HTTP.
- Next.js 16.5.1 → 16.5.3 (patch release), with the full regression.
- Tests: E2E fails on any blocked resource on every page, every print page and every chart; an injected script does not run.

---

## 6. Step 4 — Attachments (H4)

A scan or photo of the paper document, kept with its record.

| Point | Proposal |
|---|---|
| Documents **[OD-45]** | Purchase, supplier payment, expense, income, voucher |
| Files | PDF, JPEG, PNG, WebP, recognised by content, not by name; at most 5 MB each and 5 per document |
| Who **[OD-46]** | See: whoever may see the document. Add: whoever may create or edit it. No new permission |
| Removing **[OD-46]** | Only while the document is a draft. After posting, files can be added but never removed or replaced |
| Storage | On the server's disk outside the web root, under a random name; the database keeps name, size, type and SHA-256 |
| Download | Through the application after the permission check; never by a public link; always as a download, so that a file cannot run in the page |
| History | Adding, removing and downloading are written to the audit log |

- One migration: the prepared, still empty table `attachments` gets the SHA-256, its rules and guards.
- `db:verify` gets a check: every file is present and unchanged (61 → 62; Step 2a had added one).
- **Backup:** database and files together, in one archive with a list of checksums; `restore.sh` restores both. Old backups (`.dump`) can still be restored.
- No virus scanner is included; only the four file types are accepted. Salary and employee documents get no attachments.

---

## 7. Step 5 — Performance (H5)

Measured already: every report over two years of data stays under 2.1 s, posting an invoice takes about 0.17 s (docs/PHASE5_STEP8_PLAN.md §14).

Still to do:
- **Several people at once:** 20 users posting and reading on the two-year data set.
- The message log and audit log at large size, not measured so far.
- **Targets [OD-47]:** 95 of 100 postings within 1 s, screens within 2 s, no failed posting, `db:verify` clean afterwards.
- Only what misses a target is changed. An index needs a migration, so it goes to the owner first, as with OD-31.

---

## 8. Step 6 — Backup, drill, deployment guide (H6)

**No production system is touched.** Everything is written and rehearsed on a scratch machine setup.

- `docs/DEPLOYMENT.md`: one Linux server with PostgreSQL 16, the web server and worker as services that restart by themselves, and an HTTPS proxy, with ready-made example files **[OD-48]**.
- **Backup [OD-49]:** every night, encrypted, with a copy away from the server; a warning on the backup screen when the last one is older than 26 hours.
- **Restore drill** from an encrypted copy to an empty machine, timed, with the figures compared. The guide asks the owner to repeat it every three months.
- **Go-live checklist:** settings, keys, first users, opening balances against the old books, trial balance, first backup, and the way back.
- Upgrade guide from the state of `main` today, including the change to two database roles.

---

## 9. Order and steps

| Step | Content | Migration |
|---|---|---|
| 1 | Database roles | 1 |
| 2 | Unlinked reversals | 1 |
| 2a | Reversal is the exact opposite of its original (OD-50) | 1 |
| 3 | CSP, HSTS, Next.js patch | — |
| 4 | Attachments and their backup | 1 |
| 5 | Performance | — (an index only if approved) |
| 6 | Off-site backup, drill, deployment guide | — |
| 7 | Upgrade test from `fad05b8`, full regression, security scan, docs | — |

One draft PR for the phase; CI green and the owner's review after every step. Each step ends with vitest, E2E, `db:verify`, migration order, `npm audit` and gitleaks; the scale test runs in steps 1, 2, 5 and 7. Merging and production deployment each need a separate approval.

**Before real business data goes in, steps 1, 2, 3 and 6 should be done.** Attachments (4) can come later without risk.

---

## 10. Owner decisions

**All accepted as recommended, option (a), on 23-12-2026.** The server (OD-48) and the place for the backup copies (OD-49) are named by the owner before going live.

| # | Question | Options | Recommendation |
|---|---|---|---|
| **OD-41** | Scope and order | (a) §9 as it stands. (b) Steps 1, 2, 3, 6 and 7 first, go live, attachments and load test afterwards | **(a)**; (b) if you want to start using the system sooner |
| **OD-42** | Database roles | (a) Two roles, narrow rights, fixed search path; holding both login and write key stays a documented limit. (b) Two roles only, without the fixed path: **leaves the hole found in §2** | **(a)** |
| **OD-43** | If the upgrade finds an unlinked reversal in existing data | (a) Stop, change nothing, show which entry. (b) Continue and only report it | **(a)**. The application cannot have made one |
| **OD-44** | Style attributes under the CSP | (a) Allow them; scripts stay strict. (b) Forbid them too: charts and progress bars have to be rebuilt | **(a)** |
| **OD-45** | Which documents get attachments, and limits | (a) Purchase, supplier payment, expense, income, voucher; 4 file types, 5 MB, 5 files. (b) Also sales invoices, collections and returns | **(a)**. These have paper from outside; the others are printed by the system |
| **OD-46** | Attachment rights | (a) As the document; removable only in a draft. (b) A separate permission. (c) Admin may also remove after posting, with a reason | **(a)**. A posted document keeps its proof |
| **OD-47** | Speed targets | (a) 20 users at once, 95 % of postings within 1 s, screens within 2 s. (b) Other figures from you | **(a)** |
| **OD-48** | Where it will run | (a) One Linux server (Ubuntu), system services, Caddy for HTTPS. (b) Docker. (c) A hosting service you already have | **(a)**: fewest parts, certificates renew themselves. If you already have a server, tell me which system it runs |
| **OD-49** | Backups | (a) Nightly, encrypted, 14 days on the server, 12 months away from it: at worst one day of work is lost. (b) Continuous copying: at worst minutes are lost, but more to run and watch | **(a)** to start with. You choose the place for the copies before going live; **the encryption key must also be kept away from the server** |

---

## 11. Risks

| Risk | Impact | Answer |
|---|---|---|
| A right is missing for the application role | An action fails | Complete integration and E2E suites run with that role |
| Rights are lost after a restore | The application does not start | `db:grant` is part of `restore.sh`; tested |
| The CSP blocks something needed | Broken page | E2E over every page, print page and chart |
| Files and database do not match after a restore | Missing proof | One archive, checksums, `db:verify` |
| The encryption key of the backups is lost | **Backups cannot be read** | Key kept in two places; the drill uses the kept copy |

---

## 12. Done when

1. The application's login cannot change structure, switch off a guard or shadow a table; tested.
2. No journal entry of any document can be reversed without its document.
3. CSP active on every page, without an exception for scripts.
4. Attachments work, are protected after posting and come back from a backup.
5. The speed targets are met, or the owner has decided on each miss.
6. A restore drill has succeeded with an encrypted copy.
7. Upgrade from `fad05b8` keeps every row; all tests pass; nothing Critical or High is open.

---

## 13. Implementation record — Step 1 (23-12-2026)

**Built as planned (§3).** Migration `20261223000000_phase6_function_search_path` (44 in all); `prisma/seed/app-role.ts`; `scripts/db-grant.ts`; `scripts/owner-env.mjs`; the new check of `db:verify` (59). Details: docs/DATABASE.md §13; steps for an installation: README, "Two database roles".

**Worth knowing**
- `DATABASE_OWNER_URL` lives in its own file, `.env.owner`, because the web server reads everything in `.env`.
- Commands of the owner refuse to run when the two settings name different databases.
- Also without UPDATE for the application: audit log, journal lines, sign-in history and stock movements. The application never changes these rows.
- An installation that still has one role keeps working after the update; `db:migrate` and `db:verify` report it.
- The year-end close does not run the new check: the set-up of the server is not a rule of the books.
- No accounting rule, permission or row changed. The application needed no change to work with the smaller role.

**Tests**
- The application now runs with the ordinary role in all integration tests, the browser tests and CI. Tests that damage data on purpose, or prove that a guard refuses, use the owner: the guard is then tested against the stronger role. No test was removed or weakened. The server log of the full run showed no statement refused for lack of rights except the deliberate ones.
- New: `tests/integration/phase6-database-role.test.ts` (28). It also shows that the temporary-table trick works on a function *without* the fixed path.

| Check | Result |
|---|---|
| vitest | **929 / 929** (88 files) |
| E2E | **92 / 92** |
| Scale test | **53 / 53**; no slower: posting an invoice with payment takes about 0.08 s |
| Update of a filled copy from the state of `main` | Every row identical; one-role settings reported; `db:verify` 59 / 59 with two roles |
| Backup with the application's role, restore with the owner | Every row identical; an older backup that holds rights is restored too; a restore with the application's role is refused and changes nothing |
| `tsc`, `eslint`, build, migration order, `npm audit` | Clean; 0 vulnerabilities |

---

## 14. Implementation record — Step 2 (23-12-2026)

Migration `20261224000000_phase6_linked_reversals` (45 in all); one more check in `db:verify` (60). The application needed no change.

**The rule, checked by the database at commit**

| Original entry | Its reversal is accepted only when |
|---|---|
| Purchase, supplier payment, sale, customer collection | The document that holds the entry is marked reversed |
| Voucher, expense, income | The document is marked reversed and names this reversal entry |
| Opening balance (customer, supplier, cash / bank) | The opening figure shown on the customer or supplier is cleared. The entry is its own document |
| Opening stock, both returns, stock adjustment, year-end close | Never. The application does not reverse them either |
| Phase 5 documents | Their own checks, unchanged |

For every reversal: the original is marked reversed, the date is not before the original's, and only an entry of type `REVERSAL` may name an original.

**Worth knowing**
- **Expense and income had the gap too.** §2 had left them open; a test on the state of Step 1 settled it.
- **The other direction is closed as well:** an entry, purchase, supplier payment, sale or collection cannot be marked reversed without the reversal entry. Before, plain SQL could do that for an entry and for a collection. Without this half, "in the same transaction" could be avoided by doing the two parts one after the other.
- **OD-43:** on an unlinked reversal the migration stops, names the entry and leaves rows and functions as they were. After the cause is settled with the owner: `npx prisma migrate resolve --rolled-back 20261224000000_phase6_linked_reversals`, then `npm run db:migrate`.
- The rule belongs to the books, so the year-end close runs the new check too (59 there; 60 in `db:verify`).
- Three older tests reversed an entry that had no document. They now use a real one, with the same assertions.

**Found, not changed in this step: OD-50** (accepted as (a) on 23-12-2026, "Approve, start Step 2a"; built in §15). The reversal of a voucher, expense or income is linked, but nothing compares its *lines* with the original. With plain SQL, a ৳100 income could be reversed by an entry of ৳7 or to another account; `db:verify` did not notice it. The other Phase 2 – 4 entries have no such comparison either. The application always writes the exact opposite.

| # | Question | Options | Recommendation |
|---|---|---|---|
| **OD-50** | A reversal whose lines are not the exact opposite of the original | (a) Small Step 2a before Step 3: one migration and one `db:verify` check for **every** reversal, same account, party and amount with the sides exchanged; existing data as in OD-43. (b) Only the `db:verify` check. (c) Leave as a documented limit | **(a)** |

**Tests**

| Check | Result |
|---|---|
| New: `tests/integration/phase6-linked-reversals.test.ts` | 20 / 20. Every attack uses the application's own role and key; the main ones were first run without the migration, to see them succeed |
| vitest | 949 tests (89 files), all passing |
| E2E | **92 / 92** |
| Scale test | **53 / 53**. This run was about 1.4 times slower than the one of Step 1 throughout, also for reports that the change does not touch: the test machine, not the change. The new check costs about 0.1 ms per reversal and nothing for other entries; all 576 reversals of the large data set are checked in 0.06 s |
| Update of a filled copy | Every row identical; `db:verify` 60 / 60 |
| Update of a copy with an unlinked reversal | Stops, names the entry; rows and functions unchanged |
| `tsc`, `eslint`, build, migration order, `npm audit` | Clean; 0 vulnerabilities |

---

## 15. Implementation record — Step 2a (23-12-2026)

Migration `20261225000000_phase6_mirror_reversals` (46 in all); one more check in `db:verify` (61; the year-end close runs 60 of them). The application needed no change: it has always written reversals this way.

**The rule:** for every reversal entry, of every phase, the database compares the lines at commit. Account, customer, supplier, SR/DSR, employee and amount must be those of the original, with debit and credit exchanged; no line more, none less. The order and the memo do not matter.

**Worth knowing**
- Lines cannot be added to a reversal later: the existing balance guard ties them to the total of the entry (tested).
- The message names the entry only, no amounts or parties, because salary entries are reversed too.
- `db:verify` does its own comparison and does not use the guard's function, so an error in one shows in the other.
- On existing data that breaks the rule the migration stops as in OD-43, with `DMS_REVERSAL_NOT_MIRROR` and the entry's number. Recovery as in §14, with this migration's name.
- One Phase 5 test had to ask its own guard first (`SET CONSTRAINTS … IMMEDIATE`), because the new rule would otherwise answer before it. Its assertion is unchanged.

**Tests**

| Check | Result |
|---|---|
| New: `tests/integration/phase6-mirror-reversals.test.ts` (12) and one in `phase5-adjustment-reversals.test.ts` (SR/DSR deposit) | All pass. Each attack reverses the document correctly in every other respect; a control with the right lines is accepted |
| vitest | **962 / 962** (90 files) |
| E2E | **92 / 92** |
| Scale test | **53 / 53**; reports and postings as fast as in the run of Step 2 on the same machine; `db:verify` 3.2 s |
| Update of a filled copy | Every row identical; `db:verify` 61 / 61 |
| Update of a copy with a wrong reversal (another amount) | Stops, names the entry; rows and functions unchanged |
| `tsc`, `eslint`, build, migration order, `npm audit` | Clean; 0 vulnerabilities |

---

## 16. Implementation record — Step 3 (23-12-2026)

No migration, no new permission, no changed business rule.

**Content-Security-Policy** (`src/server/http/security-headers.ts`, sent by `src/proxy.ts`). Every page answer, also sign-in, "not found" and redirects, carries a policy with a new random value of 144 bits:
- scripts: only those marked with that value, and what they load; no inline script, no event handler in the HTML, no `eval`;
- everything else only from the application itself; no frames, neither in the application nor around it; forms only to the application;
- style *attributes* are allowed, nothing else inline (OD-44 (a)).

Answers of the API are data, pictures and files. Opened on their own they may load and run nothing (`next.config.ts`).

**HSTS.** In production every page answer says `max-age=86400` (one day). `HSTS_MAX_AGE` in `.env` raises it to one year (`31536000`) after the first weeks; a value that is not a number keeps one day. It covers this host name only, not its subdomains. Browsers ignore it on plain HTTP, so `http://localhost` keeps working. The proxy in front must not send a second one.

**Next.js** 16.5.1 → 16.5.3 with `eslint-config-next`; no other package changed its version by hand.

**What had to change for it**
- The style blocks of the four print pages moved to `globals.css` as named pages (`@page`), chosen by a class. The browser would have refused them whenever a print page was opened by a link. The paper is the same as before: compared in the PDF the browser makes, for all kinds.
- Every page is now made per request. Only Next.js's own "not found" page was built in advance, and such a page cannot carry the value.
- A page of our own for a failure of the page frame itself (`src/app/global-error.tsx`), instead of the built-in one.
- The checking library Zod tries at start whether `eval` is allowed. The policy refused it, harmlessly. It is now told not to try (`src/instrumentation-client.ts`), so that a blocked `eval` always means something.

**Worth knowing**
- `next dev` needs `eval`, inline styles and a web socket for its own tools; they are allowed only there.
- A script or style from another site, a chart service or a web font will not load. That is the purpose; adding one means changing the policy.

**Tests**

| Check | Result |
|---|---|
| **Every** browser test now also fails if the policy blocks anything on any page it opens, in any window (`tests/e2e/test.ts`) | Nothing blocked. This is how the `eval` of Zod was found |
| New: `tests/e2e/phase6-browser-protection.spec.ts` (6) | All pass: every page file opened with a real record, every report and statement, edit pages on real drafts; chart, progress bar, indents; paper of a print page opened by a link; headers; a visitor's own policy header is ignored |
| Attack: a page with foreign HTML in it (inline script, guessed value, event handler, `javascript:` link, script, picture and frame from another site, style block) | Nothing ran; a real server standing in for the other site received no request |
| New: `tests/unit/security-headers.test.ts` (4) | All pass |
| vitest | **966 / 966** (91 files) |
| E2E | **98 / 98** |
| `next dev` with the policy, and `HSTS_MAX_AGE` read at start | Both checked by hand: sign-in and dashboard work without a message; one year is sent when set |
| `tsc`, `eslint`, build, migration order, `npm audit` | Clean; 0 vulnerabilities |

The scale test belongs to steps 1, 2, 5 and 7; it was not run here (no change in the database or in a query).

## 17. Implementation record — Step 4 (23-12-2026)

One migration, `20261226000000_phase6_attachments`. No new permission.

**Where.** A card "Attachments" on the page of a purchase, a voucher, an expense and an income. Supplier payments have no page of their own: their list has a "Files" column. The cards are not printed.

**Who (OD-46 (a)), as built**

| Document | See and download | Add | Remove (draft only) |
|---|---|---|---|
| Purchase | purchases VIEW | purchases CREATE or EDIT | purchases EDIT |
| Voucher | accounting VIEW | accounting CREATE or EDIT | accounting EDIT |
| Supplier payment | purchases VIEW | purchases POST (the right that records a payment) | never: it has no draft |
| Expense, income | accounting VIEW | accounting CREATE and POST (the rights that record one) | never: it has no draft |

An SR / DSR self-service login gets nothing. Someone who may not see the document gets the same answer as for a file that does not exist.

**Rules held by the database too:** the document exists; at most 5 files, also when they arrive together; at most 5 MB; one of the four types; a row is never changed; it is removed only while the document is a draft, also against a posting at the same moment; the table cannot be emptied; a draft cannot be deleted while files belong to it. The migration stops, and changes nothing, if the until now unused table holds rows.

**Decisions within the approved rules, for the owner's review**
1. Files can be added to posted **and** reversed documents (the paper for a reversal belongs there).
2. Deleting a draft deletes its files; their names stay in the audit log.
3. A file that is missing or changed does not stop a backup. Everything else is saved, the file is named, and `backup.sh` ends with exit code 3. A backup that refused to run would be worse.
4. `restore.sh` adds files and never deletes one. A file in `UPLOAD_DIR` that the backup does not know stays.
5. The new check of `db:verify` is about this installation's disk, so a missing scan does not stop a year-end close (which runs 60 of the 62 checks).

**Backup.** `dms-….tar` holds `database.dump`, `files/` (attachments and the company logo) and `SHA256SUMS`. Database and file list come from one moment. `restore.sh` accepts only the expected names, checks every checksum before anything is changed, and still restores a `.dump`.

**Defect found and fixed.** `scripts/backup.sh` did not read `BACKUP_DIR` and `BACKUP_KEEP` from `.env`, although `.env.example` offers them there. The nightly backup went to `./backups` and kept 14 whatever was set. An installation that had set them will find new backups in the folder it named, and the retention now works there.

**Tests**

| Check | Result |
|---|---|
| New: `tests/integration/phase6-attachments.test.ts` (16) | All pass: rights of five roles on five kinds, page and service agree; types by content; hostile and Bengali names; limits; an endless upload is cut off; posting against removing; direct SQL; changed and missing files |
| `backup.test.ts`, `restore-script.test.ts` | Archive with files, problems, retention; full round trip; six damaged or foreign archives refused with nothing changed; `.dump` still works |
| New: `tests/e2e/phase6-attachments.spec.ts` (3) | All pass; nothing blocked by the browser policy |
| Upgrade of a filled copy of the previous version (1,442 rows) | Every row identical; `db:verify` 62 / 62 |
| Upgrade with a row in the unused table | Stops; nothing changed |
| vitest | **984 / 984** (92 files) |
| E2E | **101 / 101** |
| `tsc`, `eslint`, build, migration order, `npm audit` | Clean; 0 vulnerabilities |

The browser tests now run with a UTF-8 locale; without one, Chromium on Linux names a file with a Bengali name "download". The scale test belongs to steps 1, 2, 5 and 7; it was not run here.

## 18. Implementation record — Step 5 (23-12-2026)

No migration, no index, no new permission, no changed business rule.

**The test.** `npm run test:load` (`tests/scale/users.load.ts`), after `npm run build` and `npm run test:scale`, on the two-year database of the latter (about 11,000 invoices). It adds logs of many years: 1,000,000 audit entries, 300,000 messages, 100,000 sign-ins, 100,000 notifications. Then 20 signed-in users work over HTTP against the production build: 6 invoice, 4 receive money and enter expenses, 2 buy and pay suppliers, 2 enter orders, 2 are SRs with their own login, and 4 open every list, every report and the logs with their filters, again and again.

- **Busy day:** a pause of 1 – 3 s after every click, faster than people work. The targets of OD-47 are measured here.
- **Rush:** no pause at all, for correctness under the heaviest use. Reported, not measured against the targets.

**Found and fixed.** Opening Settings → Audit logs stopped the whole application for 2 – 3 s, for everybody. To fill two filter lists it read the entire log into the server's memory, twice. PostgreSQL now works the lists out (`auditFilterOptions`). The larger the log, the worse it would have become.

| Busy day | Target | Before | After |
|---|---|---|---|
| Postings, 95 of 100 within | 1 s | 2.7 s | **0.31 s** (half within 0.10 s; slowest 0.58 s) |
| Screens, slowest | 2 s | 4.5 s | **1.2 s** (95 of 100 within 0.24 s) |
| Failed requests | 0 | 0 | **0** |
| `db:verify` afterwards | clean | clean | **62 / 62** |

The slowest screen is the text search over all 1,000,000 audit entries. **No index is needed**, so none is proposed.

**Rush (after the fix):** no failed request, books right. Half of the postings took up to 1.6 s, 95 of 100 up to 4.7 s, the slowest 7.3 s; every screen stayed under 1.6 s. Postings wait for each other here, because they lock the same stock, accounts and number series; that is what keeps the figures right.

**Limits of the measurement.** One machine (4 processors, 15 GB) ran the application, the database and the 20 users. Network time to the office is not included. Uploading files and imports were not part of it.

**Tests**

| Check | Result |
|---|---|
| New: `tests/scale/users.load.ts` | 3 / 3; it failed before the fix |
| New: `tests/integration/phase6-performance.test.ts` | 1 / 1 |
| Scale test | **53 / 53** (on the version before the fix, which concerns the audit page only) |
| vitest | **985 / 985** (93 files) |
| E2E | **101 / 101** |
| `tsc`, `eslint`, build, migration order, `npm audit` | Clean; 0 vulnerabilities |

## 19. Implementation record — Step 6 (23-12-2026)

No migration, no new permission, no changed business rule. **No production system was touched.**

**Backup**

- With a public key of `age` in `BACKUP_RECIPIENT`, every backup (nightly and from the screen) is encrypted. The server cannot open it. A secret key put there by mistake is refused.
- `scripts/backup.sh` sends every encrypted backup that is missing at `BACKUP_COPY_TO` (through `rclone`), compares all of them with the originals, and then removes copies older than 365 days. After a failed or differing comparison nothing is removed. A copy is never overwritten. Unencrypted backups are never sent.
- Every archive carries 17 key figures from the same moment as its database: totals of the journal and of each kind of account, stock, numbers of documents. `restore.sh` compares them after the ledger checks.
- Settings → Backup warns when there is no backup or the last one is older than 26 hours, when a night failed, when a stored file is missing, and when the copy is not up to date. It notes when no key or no place is set.

**Guide.** docs/DEPLOYMENT.md with ready files in `deploy/`: two services that start again by themselves, the nightly timer (02:30 in Dhaka), Caddy; checks before the first real entry; restore; rehearsal every three months (`scripts/restore-drill.sh`); updates and the way back.

**Rehearsal** on empty Ubuntu 24.04 machines (containers with their own systemd), with the commands taken out of the guide by a program:

| What | Result |
|---|---|
| Installation by §1 – §5 | Works; `db:verify` 62 / 62; HTTPS with the application's own headers; HTTP leads to HTTPS |
| Both services killed; machine restarted | Back by themselves |
| `dms` reads the owner's password | Refused |
| Place for copies not reachable | Backup made, error on record, copy sent by the next run |
| No key, wrong key, damaged file | Refused, nothing changed |
| Rehearsal next to the running application | 5 s; removed again |
| Write key lost (§8) | New one registered; 62 / 62 |
| **Server lost:** empty machine, only the copy from the other place, the key and `.env` | **Running again after 129 s of computer time**; 62 / 62 and all 17 figures equal; the restore itself took 5 s |
| Update from `main` @ `fad05b8` by the README | 58 / 58 before, 62 / 62 after; a forgotten second role is refused with a message |

The books were small (43 journal entries, 3 files). A person needs longer than the computer: plan two hours.

**Found and fixed on the way**

| Defect | Correction |
|---|---|
| README: a new installation and an update did not say `npm run db:generate`; without it the seed fails | Added in README, the guide and docs/WORKFLOWS.md |
| The seed demanded `SEED_ADMIN_PASSWORD` in every update, so the first password had to stay in `.env` for ever | Needed only while there is no Super Admin |

**Not tried here:** a certificate from the internet (Caddy's own was used), real cloud storage (an SFTP server was used), the firewall, a mounted disk as the place for copies, and a restore of large books. The first four belong to the checks before going live (guide §11).

**Interpretations**

1. "14 days on the server" is the newest 14 backups, as `BACKUP_KEEP` always was. Backups made by hand count among them.
2. "12 months" is 365 days for every nightly copy, about 365 files.
3. The warning is on the backup screen only, as approved. Nobody gets a message.
4. Without a key the application still makes unencrypted backups, with a note on the screen; it does not refuse.

**Tests**

| Check | Result |
|---|---|
| New: encryption, copy, retention, warnings (`backup.test.ts`); figures, encrypted restore, seed without password (`restore-script.test.ts`) | 5 new tests, two extended |
| vitest | **990 / 990** (93 files) |
| E2E | **101 / 101** |
| `tsc`, `eslint`, build, migration order, `npm audit` | Clean; 0 vulnerabilities |

---

## 20. Implementation record — Step 7 (23-12-2026)

No migration, no new permission, no changed business rule. **No production system was touched.**

### 20.1 Upgrade from `fad05b8`

The old version was built from `main` @ `fad05b8` and filled its own databases; the README's steps were then followed with the new version.

| What | Small books (left by the old version's 92 browser tests) | Two years of data (11 712 invoices, 72 513 journal lines, 142 MB) |
|---|---|---|
| Migrations 43 → 47, rights and seed | 2 s for the migrations and rights | 4 s with the seed |
| Every row of every table before and after | Identical | Identical |
| `db:verify` | 58 / 58 before, 62 / 62 after | 62 / 62 after |
| Reports and statements, old program against new | 105 answers identical (6 of them the same refusal for a missing choice) | Not compared; the rows are identical |
| Second seed | Changes nothing | — |
| Schema against the migrations | No difference | — |
| Browser, with the old users and passwords | 13 / 13 (roles, attachments, backup, every page) | — |
| Encrypted backup with copy | — | 3.7 s, 13.2 MB |
| Restore from the copy into an empty database | — | 11.5 s; every row identical, 62 / 62, all 17 figures equal |

The last two lines close the gap "restore of large books" of §19.

**Refused upgrades.** Three old databases were damaged on purpose: a document not marked reversed while its entry was; a reversal that is not the opposite; a row in the unused attachments table. Each upgrade stopped with a message naming the problem, and every row stayed as it was. After one of them the backup of the old version was restored with the old `restore.sh`: identical, 58 / 58, and the upgrade then succeeded.

**Way back to the old version:** the old `restore.sh` knows one role only and stops with "must be owner of schema public" unless `DATABASE_URL` holds the owner's connection again. Now in README and docs/DEPLOYMENT.md.

**Old rows under attack** (direct SQL on the upgraded copy, as the application and as the owner of the tables): changing journal lines, stock movements, audit entries or a reversed document, deleting posted records, marking an entry reversed alone, adding an attachment without the key: all refused. As the application also refused: switching off triggers, `session_replication_role`, new or temporary tables, functions, dropping a table.

### 20.2 Security scan

| Area | Result |
|---|---|
| Routes, permissions, uploads, headers, backup, migrations, roles: all Phase 6 code read again | One defect, below |
| Raw SQL | Only fixed text with bound values |
| Dependencies | `npm audit`: 0. New direct dependency `fflate` 0.8.4 (MIT), already installed through another package |
| Secrets | gitleaks over the whole history: none |
| Older tests changed in Phase 6 | None removed, skipped or weakened. Attacks that ran as the application now run as the owner of the tables, who can do more; the number of checks went from 58 to 62 |

**Found and fixed: a file could stop the server (High).** Any signed-in user allowed to import could upload an Excel file of 1 – 400 KB that unpacks to hundreds of megabytes or names a cell a million rows down. The server then answered nobody for more than 20 – 60 s. Now the file is unpacked only up to 60 MB and read in a thread of its own, one at a time, for at most 10 s and 512 MB; other requests go on. The largest allowed file (5 000 rows, 20 columns) takes 0.6 s.

Also corrected:

- JSON (2 MB), sign-in (16 KB), import and logo requests are cut off as soon as they are too large. Before, only the proxy's 6 MB limit did that.
- Backup downloads are marked not to be cached.
- `BACKUP_COPY_TO` with rclone settings inside is refused: a password there would have reached the log.

### 20.3 Tests

| Check | Result |
|---|---|
| New: `phase6-input-limits.test.ts` (8), one in `backup.test.ts`, browser test `phase6-import-limits.spec.ts` | Pass |
| vitest | **999 / 999** (94 files) |
| E2E | **102 / 102** |
| Scale, two years of data | **53 / 53** |
| 20 users at once | 95 % of postings within 0.20 s, 95 % of screens within 0.21 s, slowest screen 1.1 s, no failed request, books right afterwards |
| `tsc`, `eslint`, build, migration order, first 43 migrations unchanged, `npm audit` | Clean; 0 vulnerabilities |

### 20.4 "Done when" (§12)

| # | Condition | State |
|---|---|---|
| 1 | The application's login cannot change structure, switch off a guard or shadow a table | Met (§13; again on upgraded rows, above) |
| 2 | No entry reversed without its document | Met (§14, §15) |
| 3 | CSP on every page, no exception for scripts | Met (§16) |
| 4 | Attachments work, protected after posting, come back from a backup | Met (§17, §19) |
| 5 | Speed targets | Met (§18; measured again above) |
| 6 | Restore drill with an encrypted copy | Met (§19; large books above) |
| 7 | Upgrade keeps every row; all tests pass; nothing Critical or High open | Met; the one High finding is fixed |

### 20.5 Known limits, still open

1. Whoever holds both the application's database login and `DMS_DB_WRITE_KEY` can act as an entitled user (accepted, OD-42).
2. The owner of the tables can switch a guard off. The application never uses that login; it is kept in `.env.owner`.
3. The account that runs the application can also reach the copies of the backups. Someone who takes over the server could delete them. Turn on versioning at the storage (docs/DEPLOYMENT.md §6).
4. PostgreSQL must be set not to log query parameters; until then the server, the worker and `db:verify` warn.
5. The client address is right only behind a reverse proxy set up as in the README.
6. Not tried, because it needs the real server: a certificate from the internet, real cloud storage, the firewall, a separate disk for copies (docs/DEPLOYMENT.md §11).
7. Accepted earlier: a day with one salary payment shows its amount as the total (Q4); refunds by journal voucher do not count in commission or targets.
