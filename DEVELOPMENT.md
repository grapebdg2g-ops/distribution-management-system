# DEVELOPMENT.md — Progress Log

Project: Distribution Management System (wholesale + retail, Bangladesh, BDT)

## Current status
**Stage:** Phase 4 (Accounting) **completed and merged into `main`** (merge commit `712fded`, 17-12-2026; both CI jobs passed). **Phase 5 (Business operations) completed and merged into `main`** (merge commit `fad05b8`, 23-12-2026; both CI jobs passed); plan: docs/PHASE5_PLAN.md. **Phase 6 (hardening, attachments, going live) completed and merged into `main`** (merge commit `8f6b098`, 23-12-2026; both CI jobs passed): Steps 1 (database roles) and 2 (linked reversals) approved; Step 2a (mirror rule) approved; Step 3 (browser protection) approved; Step 4 (attachments and their backup) approved; Step 5 (performance) approved; Step 6 (backup, restore drill, deployment guide) approved; Step 7 (upgrade test, regression, security scan) approved; docs/PHASE6_PLAN.md. **Going live: plan approved 23-12-2026; stage 0 waits for the owner's details (docs/PRODUCTION_PLAN.md).** Nothing is deployed to production.

## Phases
| Phase | Scope | Status |
|---|---|---|
| 0 | Design documents | ✅ Approved 15-12-2026 |
| 1 | Foundation: setup, DB, auth, RBAC, layout, settings, tests | ✅ Complete (pushed, commit 74a19b5) |
| 2 | Products & Inventory, Purchase (landed cost), imports | ✅ Merged into `main` 15-12-2026 |
| 3 | Sales & Customers (wholesale/retail, delivery, returns, collections, orders, counts) | ✅ Merged into `main` 16-12-2026 (merge commit `7626619`) |
| 4 | Accounting (vouchers, expenses/income, statements, opening balances, period lock, year-end close) | ✅ Merged into `main` 17-12-2026 (merge commit `712fded`, PR #3) |
| 5 | Business operations (SR/DSR, commission, staff & salary, SMS/email, targets, reports & exports) | ✅ Complete, merged 23-12-2026 (`fad05b8`) |
| 6 | Hardening, attachments, performance, deployment guide | ✅ Merged into `main` 23-12-2026 (merge commit `8f6b098`, PR #5) |

## Phase 1 — delivered

### Project & database
- Next.js 16.5.3 (App Router), React 19.3, TypeScript 5.9 (strict), Tailwind 4.3, Lucide, Recharts 3.11. Dependency versions are pinned exactly.
- PostgreSQL 16, Prisma 7.10.1 (`prisma-client` generator, `@prisma/adapter-pg`). The schema has **63 tables** (complete for all phases, so later phases add no breaking redesign).
- Migrations:
  - `…_init`: tables, enums, foreign keys, indexes.
  - `…_integrity`: hand-written database guards:
    - A balanced-entry check, deferred to commit. A line is debit XOR credit.
    - No posting to group or inactive accounts; postings only into an open financial year.
    - Journal lines, stock movements, audit logs and login history are immutable. A journal entry may only change POSTED → REVERSED.
    - One live posting per source document.
    - Maker ≠ checker on approvals. Financial years cannot overlap.
    - Single current financial year, default warehouse, walk-in customer and company profile.
- Idempotent seed: 98 permissions, 7 roles, company, current financial year with document sequences, a 46-account chart of accounts (VAT accounts inactive), the Cash money account, expense/income categories, units, the MAIN warehouse, the Walk-in Customer, and a Super Admin who must change the password at first login. **No sample business data.**

### Posting engine foundation (`src/server/posting`)
- `postJournal` / `reverseJournal`:
  - Decimal money (decimal.js, half-up rounding to 2 decimal places); checks balance before writing.
  - The party (customer, supplier or rep) is required on AR, AP, SR Receivable and Commission Payable.
  - Checks the period and financial year. Reversal requires a reason and creates a mirror entry.
- Gap-free document numbers per financial year (`SELECT … FOR UPDATE`), with configurable prefix and padding (`INV-2627-000001`).
- Derived balances only: account, customer (a negative value is an advance), supplier, trial balance.
- An ESLint rule blocks writes to ledger tables from anywhere outside the posting engine.

### Authentication & security
- argon2id password hashing. Server-side sessions: an opaque token in an HttpOnly, SameSite=Lax cookie (`Secure` in production); only its SHA-256 hash is stored.
- Sessions expire after 30 minutes idle and 12 hours absolute.
- Login protection:
  - Account lockout after 5 failures for 15 minutes.
  - Rate limits stored in PostgreSQL: 30 attempts per IP and 10 per username per 15 minutes.
  - Login history with failure reasons.
- Forced password change: the API refuses everything except change-password and logout until it is done.
- CSRF: a session-bound double-submit token plus an Origin check on every state-changing request.
- Idempotency keys: a repeated submit replays the original result instead of acting twice.
- Security headers: X-Frame-Options DENY, nosniff, Referrer-Policy, Permissions-Policy, COOP; no `X-Powered-By`.
- Uploads are validated by magic bytes and stored outside `public/`. Audit logs strip secrets.

### RBAC
- Permissions are module × action (VIEW, CREATE, EDIT, **POST**, APPROVE, DELETE, EXPORT, PRINT). Super Admin implicitly holds all.
- Every API route and page is guarded on the server. The sidebar and buttons hide what the user cannot do.
- Role editor with a permission matrix. The Super Admin role is locked; system roles cannot be deleted.
- User management: create, edit, activate or deactivate, reset password (forces a change), unlock, sign out everywhere. Guards protect the last active Super Admin.

### UI
- Purple and white theme. Fixed sidebar showing the delivered modules (all 15 are defined; each appears when its phase ships and the user has permission). Responsive drawer on small screens.
- Top bar: company logo and name, current financial year, notifications (unread count, mark read), system information, settings, profile menu, logout.
- Dashboard: Profile, Sales Today, Cash Transactions Today, Overall Balance cards, plus daily (30 days) and monthly (12 months) sales charts with a table view, sales progress, account balances and low-stock alerts.
  - All figures come from posted records (zero until Phases 2–4 post data). Each section is permission-gated.
- Pages:
  - Users, Roles & Permissions, Profile.
  - Settings: Company profile & logo, Business settings (VAT off by default; sensitive settings need `settings:APPROVE`), Notifications, Financial years, Document numbering, Audit logs, Login history, Backup.
- Accessibility: labelled landmarks (main navigation), dialogs named by their titles, form labels on every input.

### Operations
- `scripts/backup.sh` (pg_dump with retention, archive verified), `scripts/restore.sh` (confirmation, single transaction, migrate, verify).
- `scripts/verify-ledgers.ts` (`npm run db:verify`): 61 integrity checks (8 from Phase 1–2, 9 from Phase 3, 10 from Phase 4, 31 from Phase 5, 3 from Phase 6; the one on database roles is not part of the year-end close) and the parameter-logging warnings. Each failure names the records it found; the year-end close check shows the first one.
- In-app backup (Settings → Backup).
- README with local setup, tests, backup/restore and go-live security notes.

## Phase 2 — delivered (15-12-2026)

### Stock engine (`src/server/posting/stock.ts`)
- Perpetual **weighted average cost**. `planStock` locks the inventory rows (`FOR UPDATE`, product-id order), validates and values every line; `applyStock` writes the movements and the running state. Callers post the journal from the plan's exact amounts, so stock value and the Inventory account always move together, in one transaction.
- Book value = Σ `stock_movements.totalCost`. When stock reaches zero the issue takes the whole remaining value, so no rounding residue is left behind.
- **Negative stock is impossible** (`INSUFFICIENT_STOCK`, with available and required quantities). There is no flag, setting or permission that allows it (the `allowNegative` flag and the `stock.allowNegative` setting were removed on 15-12-2026), and database CHECK constraints refuse it.
- Whole-number units reject fractional quantities everywhere.
- Back-dating: since 15-12-2026 a stock document dated before a later movement of one of its products is refused (Option A, `posting/backdating.ts`). Originally it needed an Admin's approval (decision 7).

### Products (menu: Products)
- Products: list with filters (category, brand, status, low stock), create / edit dialog, delete only without history. Codes are auto-generated (P00001…) unless given. The unit cannot change after stock has moved.
- Categories (two levels), brands and units (decimal or whole-number) with create / edit / delete and case-insensitive duplicate checks.
- **Data Import** (Excel .xlsx or CSV): products, categories, customers, suppliers, opening stock, customer and supplier opening balances.
  - Header matching ignores case and spacing; downloadable CSV templates; 5 MB / 5,000-row limit.
  - Every row is validated with the same rules as the forms. Duplicates are detected both within the file and against the database.
  - Preview by result; CSV error report with spreadsheet-formula injection neutralised.
  - Commit is all-or-nothing and re-validates first: if the data changed since the preview, nothing is imported.
  - Opening stock posts Dr Inventory / Cr Opening Balance Equity with OPENING movements, only for products without stock history.
  - Opening balances post to AR / AP per party, once per party; negative amounts are advances.
  - Uploading and checking needs `imports:CREATE`; committing needs `imports:POST`.

### Purchasing (menu: Products Receive)
- Purchase drafts with live totals. The form and the server share `src/lib/purchase-calc.ts`, so they agree to the paisa.
- **Landed cost:** the invoice discount is shared by value; extra costs are shared by value or quantity (setting). A cost is either billed by the supplier (added to the payable) or paid directly from a money account. Shares are whole paisa by the largest-remainder method: they add up exactly and are never negative.
- Posting: gap-free number (PUR-2627-000001), Dr Inventory (landed value) / Cr AP / Cr money account for directly paid costs, stock IN. An optional payment can be made at posting. The list purchase price is updated to the latest rate (a back-dated purchase does not overwrite a later one).
- Supplier invoice numbers are unique per supplier among live purchases; a reversed purchase frees its number.
- **Reversal** (needs `purchases:APPROVE`) is allowed only while nothing depends on the purchase: no returns, no payments, and no later stock movement of its products. Otherwise you record a return.
- **Purchase returns** against posted purchase lines, limited to the quantity still returnable. The supplier is credited the net price; the stock removed is the landed value; capitalised costs that cannot be recovered go to Stock Loss. Settled as a credit on the supplier account or as a refund into a money account.
- **Supplier payments** (needs `purchases:POST`) are applied to the chosen purchase first, then to the oldest dues; any excess is an advance. A duplicate warning appears for the same supplier and amount within 10 minutes (the user can confirm). Reversal is by reversing entry.
- Payment status (unpaid / partly paid / paid) and dues are derived from payments and returns, never typed in.

### Suppliers (menu: Supplier)
- List with live balance (from AP journal lines), create / edit / delete (only when unused), and a ledger with a date range and running balance. You can pay a supplier or start a purchase from the supplier page.

### Stock (menu: Stock)
- Stock & valuation: quantity, average cost and value per product from the ledger. It can value stock **as of any past date**, filter, sort and export CSV.
  - A books check shows that the stock ledger equals the Inventory account.
- Movements ledger (all types, filters, document links) and a per-product stock card (opening, running balance and value).
- **Stock adjustments (maker-checker):** a draft is submitted for approval, and a different user approves it. Approval posts it in the same transaction, so an approved adjustment is always posted.
  - Gains: Dr Inventory / Cr Other Income at the entered cost.
  - Losses: Dr Stock Loss, or Dr Stock Damage for damage and expiry / Cr Inventory, at average cost.
  - A back-dated adjustment is refused at submission (and again on approval if stock moved after its date meanwhile). Editing a submitted draft withdraws the request.
- **Approvals** inbox: pending, approved, rejected and cancelled requests. You cannot decide your own request. A rejection needs a reason, and the requester is notified.
- Warehouse page (single warehouse; name, address, summary).

### API (all under `/api/v1`, same session, CSRF, permission and idempotency guards as Phase 1)
- `categories`, `brands`, `units`, `products` (+`options`), `suppliers` (+`options`, `/{id}/ledger`), `warehouse`.
- `purchases` (+`/{id}/post`, `/{id}/reverse`), `purchase-returns` (+`/{id}/post`), `supplier-payments` (+`/{id}/reverse`), `money-accounts/options`.
- `stock`, `stock/export`, `stock/valuation-check`, `stock/movements`, `stock/card/{productId}`.
- `stock-adjustments` (+`/{id}/submit`, `/{id}/decision`), `approvals` (+`/{id}/decision`).
- `imports` (+`/{id}`, `/{id}/commit`, `/{id}/cancel`, `/{id}/errors`, `templates/{type}`).
- Every money-moving POST requires an `Idempotency-Key`.

### Database (migration `20261216000000_phase2_inventory_purchases`)
- Purchase items store `netValue` and `landedValue`; extra costs record the account they were paid from.
- Partial unique index on (supplier, supplier invoice) for non-reversed purchases.
- One pending approval per document. CHECK constraints on movement value signs and on adjustment and return amounts.
- Sequences for product, supplier and customer codes.

## Phase 1 test results (15-12-2026)
| Suite | Result |
|---|---|
| `tsc --noEmit` | ✅ clean |
| `eslint .` | ✅ clean |
| Unit (money, dates, permissions, settings registry) | ✅ 24 / 24 |
| Integration on real PostgreSQL (DB integrity triggers, posting engine, auth, users & roles, settings, dashboard figures, HTTP API, backup, ledger verifier) | ✅ 73 / 73 |
| E2E, Playwright on the production build (login, forced password change, dashboard, top bar, user creation + restricted menus, role matrix, settings + audit, financial years & numbering, backup, logout) | ✅ 11 / 11 |
| `next build` | ✅ no warnings |
| Backup → restore round-trip (empty and populated target database) + `db:verify` | ✅ manual check |

`npm audit`: 3 high-severity advisories, all in `effect`, a transitive dependency of the Prisma **CLI** (dev-only, not shipped in the app). We will re-check when Prisma releases a fix.

## Phase 2 test results (15-12-2026)
| Suite | Result |
|---|---|
| `tsc --noEmit` | ✅ clean |
| `eslint .` | ✅ clean |
| Unit (Phase 1 + landed-cost / allocation maths) | ✅ 30 / 30 |
| Integration on real PostgreSQL: Phase 1 suites plus the stock engine (9), catalog (10), purchases / payments / returns / reversal / back-dating approval (13), stock levels / valuation / adjustments (8) and imports (8). Every financial scenario ends with the 8-check ledger verifier. | ✅ 121 / 121 |
| **Total `npm run check`** | ✅ **151 / 151** |
| E2E on the production build: the 11 Phase 1 tests unchanged, plus 7 Phase 2 tests (master data and validation, purchase with landed cost and part payment, purchase return, maker-checker adjustment with two users, CSV import preview and commit, stock CSV export) | ✅ 18 / 18 |
| `next build` | ✅ no warnings |
| `npm run db:verify` on the dev database and on the e2e database after the browser run | ✅ 8 / 8 checks |

## Fixes found during Phase 2 verification
- decimal.js `isPositive()` is true for 0, which produced a NaN average cost on a zero-quantity line. All sign checks now use `gt(0)` / `lt(0)`, and a lint rule bans `isPositive` / `isNegative`.
- Services threw raw ZodErrors; `parseInput` now turns them into field errors. The test helper now also resets the code sequences.
- A unique (supplier, invoice) constraint blocked re-entering a reversed purchase; it is now a partial index that excludes reversed purchases.
- Approval requests were being marked CANCELLED when used; they now stay APPROVED, for the audit trail.
- Imports matched existing codes case-sensitively; matching is now case-insensitive.
- Posting a purchase did not update the product's list purchase price, as the workflow design requires. Added, with a test.
- Final review: landed-cost / discount split rounded each share half-up and gave the remainder to the last line, which could hand a free-goods line (zero weight) a **negative** share of a paisa and block the purchase. Now the largest-remainder method: whole paisa, exact total, never negative.
- Final review: each partial purchase return was rounded on its own, so several small returns could total a paisa more than the line and leave the last return negative. Returns are now rounded on the running total.
- Final review: date fields followed the browser locale (see above).
- Final review, **found by the new CI**: the `.gitignore` rule `backups/` (meant for the local backup folder) also matched `src/app/api/v1/backups/`. The two backup API routes had therefore never been committed, since Phase 1, and on GitHub "Back up now" answered 404. The rule is now anchored (`/backups/`), the routes are committed, and no other source file is ignored. Local runs had passed because the files existed on disk.
- Final review: `pg_dump` now runs with `--no-password` and a 60-second lock-wait timeout, and is stopped after 15 minutes, so a backup can never hang a request. The e2e backup test now reports the server's message when it fails.

## Phase 2 final review (15-12-2026)
Requested by the owner before merging. Everything below is on branch `phase-2`.

1. **Date fields are DD-MM-YYYY in every browser.** The 11 native `<input type="date">` fields (which follow the browser locale) are replaced by one component, `src/components/ui/date-input.tsx`: typed DD-MM-YYYY with automatic dashes, a Saturday-first calendar popup, min/max honoured, impossible dates (31-02) flagged and never sent. Forms, URLs and the API still exchange YYYY-MM-DD. Covered by unit tests (`maskDMY`, `parseDateInput`) and an E2E test run with an **en-US browser locale and New York time zone**.
2. **GitHub Actions CI** (`.github/workflows/ci.yml`) on every pull request and push to `main`. Job *verify*: typecheck, lint, unit tests, integration tests on PostgreSQL 16, migrations on an empty database (deploy → status → `migrate diff --exit-code` against `schema.prisma` → seed twice → `db:verify`), production build. Job *e2e*: Playwright on the production build. Uses no secrets: the database is a throwaway service container with local trust auth, and the seed admin password is random per run. Every step was rehearsed locally on a clean copy of the repository (only git-tracked files, `npm ci`, no `.env`), including the browser tests on a build made from that copy.
3. **Migrations verified.**
   - Fresh database: all 3 migrations apply. `prisma migrate diff` reports **no difference** from `schema.prisma`. All 8 integrity triggers, the CHECK constraints and the partial unique indexes are present.
   - Upgrade path: a database built from `main` (Phase 1 migrations + seed) upgrades with the Phase 2 migration, matches the schema, and passes `db:verify`. **After upgrading an existing database run `npm run db:seed` again** (idempotent): it adds the main warehouse and the standard units.
4. **Costing re-audit** (WAC, landed cost, returns, movements, Inventory ↔ GL).
   - New randomised test `tests/integration/costing-reconciliation.test.ts` builds a long mixed sequence of documents:
     - purchases with discounts, supplier-billed and cash-paid costs split by value and by quantity, free goods and fractional kg;
     - partial and full returns, some refunded in cash;
     - maker-checker adjustments, payments and reversals.
   - It then replays every stock movement independently and checks:
     - the average cost and running quantity after each movement;
     - that issues are valued at average cost, and that emptying stock leaves zero value;
     - that landed shares add up to payable + direct costs;
     - that returns never exceed their line and a full return clears it exactly;
     - that Inventory GL = stock ledger, and each supplier's AP = purchases − returns − payments;
     - all 8 ledger checks.
   - It passed with the default seed and 10 other seeds (`COSTING_SEED=…`), each run 60–80 documents.
   - Two rounding edge cases were found and fixed (see *Fixes found during Phase 2 verification*).
5. **Secrets audit.** Full git history, working tree and the pushed branch:
   - The only `.env*` file ever committed is `.env.example`, which holds placeholders only.
   - No tokens, API keys, private keys or connection strings with passwords. The local database password appears in no tracked file.
   - The only literal passwords are test-user passwords inside automated tests. They exist only in throwaway test databases.

| Suite (final) | Result |
|---|---|
| `tsc --noEmit`, `eslint .` | ✅ clean |
| Unit | ✅ 35 / 35 |
| Integration (incl. costing reconciliation) | ✅ 126 / 126 |
| **Total `npm run check`** | ✅ **161 / 161** |
| E2E on the production build (incl. en-US locale date test) | ✅ 19 / 19 |
| Fresh-database migration + schema diff + seed ×2 + `db:verify` | ✅ |
| Phase 1 → Phase 2 upgrade + `db:verify` | ✅ |
| `next build` | ✅ no warnings |

## Phase 2 second review (15-12-2026)
Requested by the owner before approval.

1. **Back-dated inventory costing: analysis only, not implemented.** See [docs/BACKDATED_COSTING.md](docs/BACKDATED_COSTING.md).
   - **Risks confirmed by a probe test:**
     - issues dated after an approved back-dated document keep a wrong cost (Stock Loss now, COGS from Phase 3);
     - a back-dated stock-out is checked against today's quantity, so stock can be negative on past dates (measured: −3 units on 30-11).
   - **Recommendation:** Option A, a strict posting rule (no outbound movement after the date; never negative on any date). The full re-costing engine (Option B) waits until it is really needed. **Owner's decision needed.**
2. **Cash / bank overdraw control** (setting `payments.overdrawPolicy`, default **BLOCK**; see WORKFLOWS §2.5).
   - **Covers:** supplier payments, amounts paid at posting, and purchase costs paid directly.
   - **Checks:** the lowest balance from the payment date onward, with account rows locked.
   - **Override:** only `accounting:APPROVE` with a reason, audited.
   - **UI:** the payment and post-purchase dialogs show the refusal and, where allowed, a reason field.
   - **Tests:** `tests/integration/overdraw.test.ts` (7) and the e2e purchase test (block, then override).
3. **Landed-cost basis recorded per purchase.**
   - **Storage:** `purchases.costAllocation` is set at posting and in the POST audit entry.
   - **Display:** the purchase page shows "Shared by … (recorded at posting)", the current setting for drafts, or "not recorded" for older purchases.
   - **Related fix:** posting read the lines in an unspecified database order, and the paisa allocation depends on line order. Lines are now always read in id (entry) order.
   - **Tests:**
     - a purchases test changes the setting between two purchases;
     - the randomised reconciliation test recomputes every posted purchase's cost shares from its stored basis;
     - an e2e check.
4. **Inventory control account.**
   - **Confirmed for Phase 4:** manual journals must never post to Inventory.
   - **Enforced now, two layers:**
     - an engine allowlist of stock-moving sources;
     - a commit-time database rule that an entry's Inventory lines equal its stock movements.
   - **Docs:** the full set of required controls is in WORKFLOWS §2.6.
   - **Tests:** `tests/integration/inventory-control.test.ts` (5).
5. **Repository security review.** Report given to the owner; visibility not changed.
   - **No secrets** and no real business data (customers, suppliers, prices). Phone numbers and names are test placeholders.
   - **Commit author:** the earlier commits record the owner's personal e-mail address and a business name as the author.
   - **Design documents** describe internal controls and policies.
   - **Recommendation:** make the repository private.

Tests: 174 / 174 (35 unit + 139 integration, `npm run check`), 19 / 19 e2e. Migrations verified on an empty database (no drift) and applied to the dev database.

## Owner's decisions of 15-12-2026 (third round): implemented
| # | Decision | Done |
|---|---|---|
| 1 | Back-dated stock: **Option A**. Refuse if any movement of the product is dated after the document; never negative on any date; enter with today's date instead; audit the refusal | Yes. See below and docs/BACKDATED_COSTING.md §5 |
| 2 | **Cash & bank opening balances** in the Excel/CSV import: validation, duplicates, preview, approval before posting, double entry against Opening Balance Equity, auditable and not editable. Overdraw policy stays **BLOCK** | Yes |
| 3 | Future commits use GitHub's private no-reply e-mail address; no history rewrite, no force-push | Yes. The repository's local git config uses the `…@users.noreply.github.com` address from 15-12-2026 |
| 4 | Repository stays **public**: review the public docs for sensitive business information | Yes. See below |
| 5–6 | PR stays a draft; no merge, no Phase 3 | Yes |

### 1. Back-dated stock documents (Option A)
- **Rule:** `src/server/posting/backdating.ts`, called by the stock engine under the inventory row locks.
  - Every stock document is covered: purchases, purchase returns, adjustments (also at submission), opening stock, reversals.
  - A document is refused when any of its products has a movement dated after the document's date.
  - Same-day dates, earlier dates for other products, and past dates after every movement are allowed without approval.
- **Never negative on any date:** follows from the rule. No movement can precede a later one, so the quantity checked at posting is also the quantity on every later date.
- **Today's date instead:**
  - the refusal names the products and their last movement dates;
  - purchases, returns and adjustment submissions accept `useTodayDate`;
  - the screens show "Change the date to DD-MM-YYYY and post / submit".
- **Audit:** refusals are written as `REJECT_BACKDATED` with the reason, outside the rolled-back transaction. A re-dated document records `dateChangedFrom`.
- **Removed:** the Admin-approval path and the setting `stock.backdatedRequiresApproval` (a stored value is ignored). The migration closed pending `BACKDATED_STOCK` requests.

### 2. Cash & bank opening balances (import type `MONEY_ACCOUNT_OPENING_BALANCES`)
- **Columns:** Account Name, Type, Bank / Provider, Account Number, Branch, Opening Balance.
  - An existing account is matched by name.
  - New bank and mobile-banking accounts are created on approval, with their own ledger account under 1120 / 1130.
- **Checks:**
  - **Errors:** amount > 0; type must match an existing account; inactive account; transactions before the opening date; a new account without type, bank / provider or number; new cash accounts.
  - **Duplicates:** one opening balance per account (reversed ones do not count); a name or bank account number repeated in the file or the books.
- **Approval (maker-checker):**
  - the uploader submits;
  - an approver with `approvals:APPROVE` and `accounting:APPROVE` (Accountant, Admin) who is neither the uploader nor the submitter approves on the Approvals screen or the import page;
  - the file is re-checked and posted in the same transaction;
  - rejection needs a reason and cancels the import;
  - the import can never be committed directly.
- **Accounting:** one journal entry, source OPENING_BALANCE: Dr each money account / Cr Opening Balance Equity.
  - Balances are never stored; posted lines cannot be edited or deleted (database triggers).
  - Upload, request, decision and commit are audited.

### 4. Public repository review
- **No secrets:**
  - only `.env.example` with placeholders;
  - CI uses no secrets;
  - test passwords and phone numbers are fixtures.
- **No real business data:** no customers, suppliers, prices, staff or bank details. Seeds hold only system defaults (chart of accounts, roles, Walk-in Customer, Main Warehouse, Cash in Hand).
- **Changed:**
  - removed the business name from DEVELOPMENT.md;
  - reworded the VAT decision to "off by default" (it stated the business's VAT registration status) in docs/PHASE1_PLAN.md and a test comment.
- **Left public, low sensitivity:**
  - the design decisions in docs/PHASE1_PLAN.md §4 (delivery model, commission basis, overpayment handling). They describe how the software works and contain no figures.
  - the security design (sessions, rate limits, CSRF, backups). It holds no keys and relies on no obscurity.
- **Cannot be changed without rewriting history (not done, as instructed):** earlier commits show the personal e-mail address and the business name as author.

Tests: 188 / 188 (35 unit + 153 integration, `npm run check`), 21 / 21 e2e.
- **New integration tests:** `backdating.test.ts` (9), `money-opening-import.test.ts` (7).
- **New e2e tests:** the cash opening balance approved by an Accountant; a back-dated purchase refused and posted with today's date.
- **Migration `20261217000200`:** verified on an empty database (no drift) and applied to the dev database.

## Owner's final decisions before merge (15-12-2026, fourth round): implemented
| # | Decision | Done |
|---|---|---|
| 1 | **Negative stock impossible everywhere**, adjustments included; the setting removed; no one may bypass it | Yes |
| 2 | **Commit author:** the GitHub username instead of the business name, still with the private no-reply e-mail; history unchanged | Yes. Author `grapebdg2g-ops <287661699+grapebdg2g-ops@users.noreply.github.com>` from this round's commit |
| 3 | **Independent approval for every opening import** (opening stock, customer and supplier balances, as already for cash & bank) | Yes |
| 4–7 | Repository stays public; all test suites and both CI jobs pass; docs updated; no merge, no Phase 3 | Yes |

### 1. Negative stock
- **Removed:** the setting *Allow negative stock (with approval)* (`stock.allowNegative`; a stored value is ignored and cannot be saved again) and the engine's `allowNegative` flag. The stock engine has no override for any user, role or document type.
- **Database:** CHECK constraints `inventory.qtyOnHand ≥ 0` and `stock_movements.qtyAfter ≥ 0` (migration `20261217000300_no_negative_stock`) refuse it even for direct SQL.
- **Unused:** the approval type `NEGATIVE_STOCK` stays in the enum but is never created and is hidden from the Approvals filter.
- **Tests:** `tests/integration/negative-stock.test.ts` (14). Plus the engine test with direct SQL and the existing purchase, return and reversal tests.
  - every adjustment reason, approved by a Super Admin;
  - down to exactly zero, then 0.001 kg more;
  - stock that never existed;
  - a second adjustment crossing zero;
  - a multi-product adjustment;
  - concurrent approvals;
  - purchase returns and reversals of stock that has left;
  - negative quantities refused in purchases and opening stock;
  - a legacy stored setting value has no effect.

### 3. Opening imports need independent approval
- **Coverage:** `requiresApproval` on OPENING_STOCK, CUSTOMER_OPENING_BALANCES, SUPPLIER_OPENING_BALANCES and MONEY_ACCOUNT_OPENING_BALANCES. Direct import is refused.
- **Approval:** the approver needs `approvals:APPROVE` + `accounting:APPROVE` and is neither the uploader nor the submitter.
- **Re-validated:** at submission (the request states rows and total) and again inside the approving transaction.
- **Audited:** IMPORT_UPLOAD → REQUEST_APPROVAL (submission) → APPROVE + IMPORT_COMMIT (posting), or REJECT with the reason. The requester is notified.
- **Accounting:** one OPENING_BALANCE journal entry per import against Opening Balance Equity. Opening stock writes matching OPENING stock movements.
- **Frozen once posted:** journal and stock records are immutable. New triggers (migration `20261217000400_opening_import_controls`) also freeze a committed import and a party's posted opening balance.
- **Tests:** `tests/integration/opening-import-approval.test.ts` (11): approval and rejection per type, independence of uploader and submitter, re-validation at submission and approval, double entry, frozen records. The existing import tests now post through approval.

Tests: 213 / 213 (35 unit + 178 integration, `npm run check`), 21 / 21 e2e. Migrations `20261217000300` and `20261217000400` verified on an empty database (no drift) and applied to the dev database.

## Migration naming rule (applies to every future migration)
Prisma applies migrations in the **lexicographic order of their folder names**. It never compares them with the clock or with the date they were written. The order of the folder names *is* the order of the database's history.

**Current latest migration: `20261217000400_opening_import_controls`.** Every new migration must be named after it.

**Why this matters now:**
- The Phase 2 migrations carry timestamps of 16-12-2026 and 17-12-2026, although they were written on 15-12-2026. The names were chosen by hand to keep the sequence, because `prisma migrate dev` cannot be run by the AI agent.
- They are correct and must stay as they are. Renaming an applied migration makes Prisma treat it as both missing and new on every database that already has it.
- The danger is the **next** migration. `prisma migrate dev` names a migration from the current clock, so one created before 18-12-2026 gets a timestamp such as `20261215…`. That sorts *before* migrations that already exist.
- On a fresh database it would then run too early. In a rehearsal, such a migration failed a fresh install with `P3018: column "costAllocation" of relation "purchases" does not exist`.
- On an upgraded database the same migration runs last, so fresh and upgraded databases would follow different histories.

**Rules:**
1. Name every new migration `<YYYYMMDDHHMMSS>_<snake_case_description>`, with a timestamp **later than the latest existing migration**, currently `20261218000200` (Phase 3). Example: `20261219000000_vouchers`. After that, each new one must be later than the previous one.
2. If `prisma migrate dev` (or `migrate dev --create-only`) generates an earlier timestamp, **rename the new folder before committing it**. Pick the next free timestamp after the latest existing one, then run `npm run db:check-migrations`.
3. Every migration needs its own timestamp. Two migrations in one change use consecutive values (`…000000`, `…000100`).
4. **Never** rename, edit or delete a migration that has been committed. Applied migrations are history. A correction is a new migration.
5. Hand-written SQL (triggers, constraints, enum values) follows the same naming. After writing a migration, check it with `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` on a database that has all migrations applied.

**Enforced by CI.** The step *Migration order* in the *verify* job runs `scripts/check-migration-order.ts` (`npm run db:check-migrations`). It compares the change with its base commit: the target branch of a pull request, or the previous commit of a push.

It fails when:
- a new migration does not sort after the latest existing one;
- an existing migration was modified, renamed or deleted;
- a name is malformed;
- two migrations share a timestamp.

**Local use:**
- `npm run db:check-migrations` compares the working tree (uncommitted migrations included) with `origin/main`.
- `npm run db:check-migrations -- <ref>` compares with any other commit.

Unit tests: `tests/unit/migration-order.test.ts`.

## Migration-order guard (15-12-2026): implemented
- **Owner's question:** why are migrations dated 17-12-2026 on 15-12-2026?
  - **Answer:** the names were hand-chosen sequence numbers, not clock times.
  - The current order is correct. It was verified on an empty database and by upgrading a database built from the Phase 1 commit (`74a19b5`, its own migrations and seed): all 8 apply in order, the result equals `schema.prisma`, and `db:verify` passes.
  - Migration history is **unchanged**: nothing renamed or edited, no commit rewritten.
- **Added:**
  - the CI step *Migration order* (checkout now fetches full history so the base commit is available);
  - `scripts/check-migration-order.ts` and the npm script `db:check-migrations`;
  - unit tests `tests/unit/migration-order.test.ts` (7);
  - the naming rule above.
- **Rehearsed:** a new migration named `20261215150000_…` and an edited existing migration were both refused (exit code 1). The real set passes against `main` (6 new migrations, in order) and against `HEAD`.

## Fixes found during Phase 1 verification
- Backup list crashed once a backup existed (Node 22 `fs.Stats` dates are getters and are lost when spread). Fixed; covered by `tests/integration/backup.test.ts` and the E2E backup test.
- Dialogs had no accessible name, and the navigation landmark label sat on the wrong element. Both fixed.
- Build-tracing warnings for runtime-configured upload and backup folders. Fixed.

## Carried over to later phases
- ~~More cash accounts (petty cash etc.), editing money-account details and transfers between accounts~~: done in Phase 4 (money accounts, contra vouchers). Opening balances of cash, bank and mobile-banking accounts can already be imported.
- ~~Correcting a posted opening balance (by reversal)~~: done in Phase 4 (Accounting → Opening Balances).
- ~~Sales must refuse to sell more than is in stock~~: done in Phase 3 (the stock engine and the database refuse it).
- ~~Physical stock count sheets~~, ~~low-stock notifications~~, ~~customer screens~~, ~~credit-override approvals~~: done in Phase 3.
- ~~Approval screens for reversals and journal vouchers~~: done in Phase 4 (Accounting → Approvals).
- A Sales Representative's dashboard limited to their own customers: delivered in Phase 5 Step 2 for logins linked to an SR/DSR record.
- ~~Content-Security-Policy with nonces and HSTS~~: Phase 6 Step 3 (docs/PHASE6_PLAN.md §16).
- Dark mode: not planned unless requested.
- Back-dated stock documents are refused (Option A). Exact restating of old costs (Option B) is not planned unless needed. Closed-period protection: done in Phase 4 (period lock, enforced by the database on every posting path).
- Movements posted before 15-12-2026 may already be out of date order (back-dated with the old Admin approval); the rule applies to new documents.
- Purchases posted before 15-12-2026 (second review) have no recorded landed-cost basis; they show "not recorded".
- ~~Phase 4: the voucher screens must not offer the Inventory account, plus the other controls in WORKFLOWS §2.6~~: done in Phase 4 (and checked by `db:verify`).
- The E2E suite must run as a whole (Phase 2 tests use users and passwords created by Phase 1 tests).

## Phase 3 — completed and merged (16-12-2026)
Approved by the owner and merged into `main` with merge commit `7626619` (tree identical to the approved commit `debb4d1`); both CI jobs passed on `main`.

Scope and decisions: docs/PHASE3_PLAN.md (Q1–Q10). Built in seven steps on branch `phase-3`, each tested and pushed:

| Step | Commit | What |
|---|---|---|
| 0 | `86f2f23` | Docs: plan revision, Q10 clarification |
| — | `fe3924c` | Migration `20261218000000_phase3_sales` |
| 1 | `a5a3c94` | Customers (list, profile, ledger/statement, due list & ageing, special prices, credit limits, Walk-in Customer) and the minimal SR/DSR list (Q2) |
| 2 | `a60492a` | Sales invoices: pricing (special → wholesale/retail), rate rule (Q1), item and invoice discounts (Q8), below-cost approval, credit override, round-off (Q5, Q10), delivery status, posting, reversal, A4 print and 80 mm receipt (Q7) |
| 3 | `56b8f19` | Collections, allocations, applying customer credit, reversal, money receipt, duplicate warning |
| 4 | `798ef10` | Sales returns (Q4, Q9) and migration `20261218000100_phase3_return_unit_credit` |
| 5 | `fc0a8d3` | Sales orders and invoices from orders (Q3) |
| 6 | `9b2a88f` | Stock count sheets, low-stock notifications after adjustments, registers |
| 7 | this commit | `db:verify` Phase 3 checks, Phase 3 menus shown (`DELIVERED_PHASE = 3`), docs |

### Sales invoices (menu: Sales)
- Draft → post. Drafts carry `DRAFT-…`; the gap-free `INV` number is taken at posting. Posting re-runs every check under the stock row locks: prices for the posting date (a changed price refreshes the draft and asks to post again), rate rule, below-cost approval, credit limit, Walk-in full payment, no negative stock, Option A back-dating.
- **Q1:** the resolved price (special price → wholesale/retail) is stored as `listRate`. Only `sales:APPROVE` (with `pricing.allowPriceEdit`) may set another rate; the setter is stored (`rateSetById`), re-checked at posting, and enforced by a DB constraint. A net price (after item discount and the line's share of the invoice discount) below WAC needs an independent `PRICE_BELOW_COST` approval for every user, Super Admin included: the approver can be neither the requester nor the creator, and may not post it (`APPROVER_CANNOT_POST`). The approval stays valid only while the approved figures are unchanged and the loss per unit at posting is not larger.
- **Q5 / Q10:** round-off within ±`sales.roundOffLimit` (default 1.00, range 0–10; DB backstop ±10). Only Admin or Super Admin holding `settings:APPROVE` may change the limit; a custom role with `settings:APPROVE` is refused.
- **Q6 / Q9:** the Walk-in Customer is cash only: retail prices, paid in full at posting, no collections, returns always refunded. Enforced in the services and by DB triggers.
- Reversal (`sales:APPROVE`) only while no return, later collection or later stock movement depends on the invoice; a payment taken at sale is refunded from the same account.

### Collections (menu: Sales → Collections)
- `sales:POST` to record, `sales:APPROVE` to reverse. Allocated to chosen invoices or oldest first; any excess stays as customer credit (AR credit balance), which can be applied to later invoices. A likely duplicate (same customer, amount, date and reference) needs confirmation. Reversal refunds through the overdraw policy.

### Sales returns (menu: Sales → Sales Returns)
- Only against a posted invoice of the same customer, line by line. Credit = the line's net value (line total less its share of the invoice discount) shared by quantity; cost = the line's cost of sale shared by quantity; the last units take the remainder, so a full return clears the line exactly (Q4).
- **Settlement (owner's rule, 16-12-2026):** the credit first reduces what is still outstanding on the invoice (Cr AR). Only the rest may be refunded from a money account (overdraw policy), and never more than was collected on the invoice and not yet refunded. An unpaid or partly paid invoice whose return fits in its outstanding amount gets no money refund. Without a refund account the rest is a customer advance. Credit beyond what the invoice charged (possible only after a negative round-off) reverses that round-off (Cr Rounding) instead of being paid or credited. The Walk-in Customer always pays in full at the sale, so its whole credit is refunded (Q9 unchanged). Each posted return stores `refundAmount` and `roundOffAmount`; the database recomputes the split at posting. A collection that a refund relied on can no longer be reversed (`COLLECTION_FUNDS_REFUND`).
- Journal: Dr Sales Returns / Cr AR (account credit) + Cr money account (refund) + Cr Rounding (round-off reversed); restocked: Dr Inventory / Cr COGS at the original cost; damaged: Dr Damaged Stock Write-off / Cr COGS.
- Posted returns cannot be edited, deleted or reversed (a further correction is a new document).

### Sales orders (menu: Order Management)
- Draft (orders CREATE/EDIT), confirm with an `SO` number (orders:POST), cancel with a reason (orders:APPROVE). **No reservation (Q3)**: stock on hand and open-order quantity are shown for information; stock is checked only when an invoice is posted.
- Invoice from order: customer and products fixed, up to the pending quantity; the order's invoiced quantity moves only when the invoice is posted or reversed. An invoice may keep a rate set on the order by a `sales:APPROVE` user (re-checked at posting). Cancelling is refused while draft invoices exist; a cancelled order stays cancelled if one of its invoices is reversed.
- Pending quantities screen with CSV export.

### Stock counts (menu: Stock → Stock Counts)
- Sheet = snapshot of system quantities; the counter enters counted quantities. Submitting turns the differences into a "Physical count" adjustment that goes through the Phase 2 approval: maker ≠ checker, `approvals:APPROVE` **and** `stock:APPROVE`, never the counter. Gains are valued at the current WAC. The sheet gets its `CNT` number when the adjustment posts. A sheet without differences is closed with no adjustment. Stale snapshots are flagged and can be taken again while the sheet is a draft.

### Low-stock notifications
- In-app, to users who can view stock, when a posted sale or adjustment takes a product from above its minimum to at or below it (settings `stock.lowStockAlerts`, `notify.lowStock`). SMS / e-mail: Phase 5.

### Dashboard and registers
- Dashboard "Sales Today", receivables and sales charts read posted invoices.
- Registers (Sales → Registers): sales, collections, sales returns, gross profit by invoice, plus the customer due list. Filters: dates, search, channel, SR/DSR. Totals, CSV export, print / save as PDF (browser print layout; no PDF library was added). Gross profit shows costs, so it also needs `reports:VIEW` / `reports:EXPORT`.

### Database (migrations `20261218000000_phase3_sales`, `20261218000100_phase3_return_unit_credit`, `20261218000200_phase3_return_refund_limit`)
See docs/DATABASE.md §10. Six columns added: `sale_items.invoiceDiscountShare`, `sale_items.rateSetById`, `sales.belowCostApprovalId`, `sales_order_items.listRate`, `sales_order_items.rateSetById`, `sales_payments.atSaleId`; sequences `rep_code_seq`, `employee_code_seq`. The third migration adds `sales_returns.refundAmount` and `sales_returns.roundOffAmount` (the return refund rule). Everything else is constraints and triggers. No table or column renamed or dropped; no earlier migration changed.

### `db:verify` (17 checks; 9 new)
Invoice AR = grand total less payment at sale · allocations within receipt and invoice total · return refunds ≤ collected on the invoice, and each return's AR credit matches its stored split · COGS account = stock ledger cost of sales (less damaged returns) · Walk-in Customer balance 0 · every below-cost line has an independent approval · order invoiced quantities = posted invoices · returns ≤ quantity sold · posted counts ⇔ posted physical-count adjustment.

### Deviations from the plan and limitations (reported to the owner)
- **Returns of VAT invoices are refused** (`RETURN_VAT_NOT_SUPPORTED`): a VAT credit note is not built. VAT is off by default, so no current invoice is affected.
- **A second Phase 3 migration** (`20261218000100`) tightens the DB backstop for return credit to a per-unit limit; the first version only capped the whole line.
- **A third Phase 3 migration** (`20261218000200`) implements the owner's return refund rule of 16-12-2026 (two columns, the posting check, and a guard on reversing a collection that funded a refund). It replaces two trigger functions; the earlier migrations are not changed.
- Sales returns cannot be reversed (correction by a new document, per Q4's spirit).
- A return's account credit beyond what was still due (only when no refund account is chosen, or the refund is capped) is a customer advance; it is not re-allocated by "apply credit".
- The `db:verify` check "allocations within the invoice" no longer adds account-credited returns: such a credit beyond the due is a customer advance, not a payment of the invoice. The new settlement check covers returns.
- Customers are never hard-deleted (deactivated instead).
- An invoice from an order may inherit a rate a `sales:APPROVE` user set on the order (Q1 still holds: the setter is recorded and re-checked at posting).
- Stock count approval also needs `stock:APPROVE` (plan §4) in addition to the Phase 2 `approvals:APPROVE`.
- "PDF" for registers and documents is the browser's print-to-PDF of a print layout; no PDF library was added (server-side PDF came in Phase 5 Step 8a).
- The E2E suite reuses one signed-in session per user, to stay under the production login rate limit (30 per IP per 15 minutes), which was not relaxed.

## Phase 3 test results (16-12-2026)
| Suite | Result |
|---|---|
| `tsc --noEmit`, `eslint .` | ✅ clean |
| Unit + integration on real PostgreSQL (`vitest run`): Phase 1–2 suites plus customers & SR/DSR (10), sales invoices incl. Q1/Q5/Q6/Q8/Q10 and API (28), collections (9), returns (10), return refund rule (16), orders (6), stock counts (6), registers (2), dashboard (8), `db:verify` Phase 3 checks; every financial scenario ends with the ledger verifier | ✅ **317 / 317** (38 files) |
| E2E (Playwright, production build): Phase 1 (11) and Phase 2 (10) unchanged, Phase 3 (11): menus, customer, SR/DSR & statements, data-entry draft + accountant posts, below-cost approval by a third person, Walk-in, collection + duplicate + reversal, Walk-in return, order → partial invoice, stock count with two users, registers + CSV | ✅ **32 / 32** |
| Migrations: fresh database (11 migrations); upgrade from Phase 2 `main` (8 migrations + seed, `db:verify` 8 / 8, then 8 → 11, seed twice, `db:verify` 17 / 17); the third migration also applied on a database holding Phase 3 data (back-fill, `db:verify` 17 / 17); schema diff shows no drift | ✅ |
| `npm run db:check-migrations` | ✅ existing 8 unchanged, 3 new in order |


## Phase 4 — completed and merged (17-12-2026)
Branch `phase-4`, PR #3, merged into `main` by merge commit `712fded` (17-12-2026) after the owner's final review; both CI jobs passed on `main`. The open security limits (table-owner role, holder of the database login and `DMS_DB_WRITE_KEY`, PostgreSQL parameter logging, CSP / HSTS) remain **open** for Phase 6. Plan and as-built notes: docs/PHASE4_PLAN.md (§16 lists the deviations). Workflows: docs/WORKFLOWS.md §9. Database: docs/DATABASE.md §11.

| Step | Commit | Delivered |
|---|---|---|
| 0 | `9d96276` | Docs: Phase 3 completed; approved plan added |
| 1 | `670a854` | Migrations A–D; posting-engine guards (period lock, inactive and restricted accounts); approval limit Admin-only (C2) |
| 2–3 | `2cf3f22` | Chart of Accounts management (D3, C5); money accounts and petty cash (D4) |
| 4–6 | `90f03e3` | Expenses and other income (D5, EX / IN); vouchers RV / PV / CV / JV with JV approval (D1, C1, D9, D10, C3); reversals (D7, D8) and the accounting approvals inbox |
| 7 | `1ff4caf` | Statements (TB, GL, P&L, BS, Cash Flow with Unclassified, Cashbook, cash position, supplier statement, registers), CSV and print (D16, D17) |
| 8 | `f0cf04f` | Opening balances review, correction by reversal, 3900 → Capital (D12) |
| 9 | `4f1dea8` | Period lock, unlock (two Admins), year-end close (D13, D15, C4, C6) |
| 10 | `1f2040b` | 10 new `db:verify` checks (27 in all); dashboard accounting widgets with permission scoping |
| 11 | `2fa1bed` + this commit | Upgrade test from a Phase 3 database, security scan, migration `…000900_phase4_no_truncate`, `scripts/restore.sh` fix, `effect` override, docs; then (owner's approval of 16-12-2026) migration `…001000_phase4_document_guards`: database guards for posted purchases, purchase returns, supplier payments, stock adjustments and stock counts |
| Final review | this commit | Security remediation (owner's approval of 16-12-2026): migration `…001100_phase4_approval_audit_integrity` — approval requests and audit entries only through the application (write key `DMS_DB_WRITE_KEY`), approval workflow rules in the database; `npm run db:register-write-key`; 17 direct-SQL attack tests (`phase4-approval-integrity`) |

**Migrations:** 12 new, forward-only (`20261219000000` … `20261219001100`); the 11 earlier ones are unchanged (`npm run db:check-migrations`).

### Step 11 security scan (16-12-2026)
| Area | Result |
|---|---|
| Authentication, sessions, CSRF (same origin + token on every unsafe request), login rate limit | ✅ tested (`phase4-security`, Phase 1 suites) |
| Authorization: every Phase 4 route declares its permission or checks it in the handler; Admin-only unlock / close in API, service and DB; custom roles cannot become Admin; maker ≠ checker in service and DB | ✅ |
| Period lock and closed year on every posting path; approval and reversal rules in the database | ✅ (`accounting-period`, `phase4-db-guards`) |
| SQL injection: Prisma parameters everywhere; raw SQL only with fixed strings; hostile parameters return 422 / 404 | ✅ |
| XSS: React escaping, no `dangerouslySetInnerHTML`; CSV formula cells neutralised | ✅ |
| Secrets: gitleaks over all 29 commits and the working tree — no leaks (only git-ignored `.next/` build output); `.env` ignored; test data synthetic | ✅ |
| Dependencies: `npm audit` reported 3 **high** (GHSA-7589-6fvf-x4pw, ReDoS in `effect` ≤ 3.22.0 via Prisma 7.10.1's CLI config, also on `main`) | ✅ **fixed**: `overrides.effect = 3.22.6`; `npm audit` 0 vulnerabilities |
| Audit log / ledger tampering: row triggers block UPDATE / DELETE, but **TRUNCATE** bypassed them (Medium) | ✅ **fixed**: migration `…000900` refuses TRUNCATE on 23 protected tables; tested |
| Failed upgrade: a migration that fails part-way stays half-applied; `restore.sh` could not restore over it (Low / operational) | ✅ **fixed**: restore empties the schema inside its single transaction; tested on a broken upgrade |
| Posted Phase 2 documents (purchase returns, stock adjustments, stock counts; purchases / supplier payments) had no database row guard — plain SQL could change them (Medium, since Phase 2) | ✅ **fixed** (owner's approval of 16-12-2026): migration `…001000_phase4_document_guards`; 24 direct-SQL attack tests (`phase4-document-guards`) |
| **Database protection is not tamper-proof:** the application's database role owns the tables, so anyone with its credentials (or a superuser) can `ALTER TABLE … DISABLE TRIGGER`; its sessions cannot use `session_replication_role` (tested) (Medium, deployment) | ✅ closed for the application's login in Phase 6 Step 1 (two roles; docs/PHASE6_PLAN.md §13). Was: open until Phase 6, separate migration-owner and runtime roles (docs/DATABASE.md §11, "Limits of the database protection") |
| Direct SQL could insert an approval request already APPROVED naming two real users, decide a pending one, or add audit entries (Medium, needs direct database write access) | ✅ **fixed** (owner's approval of 16-12-2026, Phase 4 final review): migration `…001100_phase4_approval_audit_integrity`. Approval and audit writes need the application's write key (the database keeps only its SHA-256); a request starts PENDING; only an active second user with the type's permissions decides (SQL copy of `canDecide`); type / document / reason / payload / requester never change; a decided request never changes; no request is deleted; server timestamps. 17 direct-SQL attack tests (`phase4-approval-integrity`). **Remaining (Medium, deployment):** whoever holds both the server's `DMS_DB_WRITE_KEY` and the database login can act in any entitled user's name; the owner role can replace `dms_app_key_hash()` with DDL — both close with the Phase 6 database roles (docs/DATABASE.md §11) |
| The write key reaches PostgreSQL as a bound parameter: it is not in `pg_stat_activity` or ordinary statement logs, but a server that logs query parameters (`log_parameter_max_length`, `log_parameter_max_length_on_error`, `auto_explain` with parameters) would write it to the log (Medium, operational) | ⚠️ open: production must keep parameter logging off (docs/DATABASE.md §11) |
| No CSP / HSTS headers; cookie `secure` only in production (Low) | ⚠️ Phase 6 (HSTS at the reverse proxy) |

No Critical or High issue remains. The open limits above (table-owner role, holder of both the write key and the database login, parameter logging, CSP / HSTS) are **not** solved; they are documented and, except for the logging setting, deferred to Phase 6.

## Phase 4 test results (16-12-2026)
**Final result** (code and migrations at commit `5f75699`; later commits change documentation only): unit + integration **476 / 476** (50 files), E2E **42 / 42**, migrations **23 / 23** in order with the 11 existing unchanged, `db:verify` **27 / 27** (fresh, upgraded and E2E databases), typecheck, lint and build clean, CI green on both jobs. Rows marked "before the final review" are earlier results kept for the record.

| Suite | Result |
|---|---|
| `tsc --noEmit`, `eslint .` | ✅ clean |
| Before the final review (at `2b9f4d1`): unit + integration on real PostgreSQL (`vitest run`): Phase 1–3 suites unchanged in intent, plus CoA, expenses / income, vouchers, reversals, statements, opening balances, period lock / unlock / close, database guards, `db:verify` tampering tests, dashboard scoping, security (CSRF, 401 / 403, injection, TRUNCATE, audit log), 24 direct-SQL attacks on posted purchases, purchase returns, supplier payments, stock adjustments and stock counts (`phase4-document-guards`) | ✅ **456 / 456** (48 files; 317 at the end of Phase 3) |
| Final review (migration `…001100`): the suites above plus `phase4-approval-integrity` (17 direct-SQL attacks: decided inserts, SQL decisions, self-approval, forged identity, wrong or missing key, changed document / amount / type, reuse for another voucher, edits and deletes of decided requests, forged audit entries, server timestamps, the application workflow, simultaneous requests and decisions) and `write-key` unit tests (3); test fixtures that wrote approval or audit rows directly now write them through the application's keyed transactions, with the same assertions | ✅ **476 / 476** (50 files) |
| E2E (Playwright, production build): Phase 1–3 (32) unchanged, Phase 4 (10) | ✅ **42 / 42** (also after migration `…001100`) |
| `next build` | ✅ |
| `npm run db:check-migrations` | ✅ 23 in order; existing 11 unchanged |
| Fresh database: `migrate deploy` (23), `migrate status` up to date, schema diff empty, seed twice (write key registered, then unchanged; a missing key or a different key is refused), `db:verify` | ✅ 27 / 27 |
| **Upgrade from Phase 3, before the final review** (`main` @ `7626619` built and its E2E run to fill a database with real Phase 3 flows; `db:verify` 17 / 17): `migrate deploy` 11 → 22 (repeated after migration `…001000` on a newly filled Phase 3 database: 2 purchases, 1 return, 1 supplier payment, 2 adjustments, 1 count), schema diff empty, seed twice, `db:verify` 27 / 27; every table compared with the pre-upgrade copy — only change the intended EXP- / INC- → EX- / IN- sequence prefixes; the app on the upgraded database: login, dashboard, expense EX-…-000001, balanced trial balance and balance sheet, lock, close-check, permission refusals; after `…001000`: direct-SQL UPDATE / DELETE / TRUNCATE on the existing Phase 3 purchases, return, payment, adjustments and count all refused, and a new purchase, a payment and its reversal, and a maker-checker adjustment all work, then `db:verify` 27 / 27 | ✅ |
| **Failed upgrade**: migration 000700 made to fail → partial state confirmed and Prisma blocks further deploys; `restore.sh` returns the database exactly to the backup (data, migrations table, functions, triggers); a restore failing at its last statement leaves the database unchanged; redeploy then reaches 27 / 27; Phase 4 backup → restore round trip identical | ✅ |
| **Upgrade from Phase 3 after `…001100`** (`main` @ `7626619` rebuilt, its 32 E2E tests fill a database; `db:verify` 17 / 17; 4 approved requests, 60 audit entries): `migrate deploy` 11 → 23, schema diff empty, seed twice registers the key, `db:verify` 27 / 27; every table compared with the pre-upgrade copy — only the intended EX- / IN- prefixes differ; on the existing Phase 3 approvals: SQL decision change, re-pointing to another document, deleting, cancelling a posted sale's approval all refused; forged approved insert and forged audit entry refused; a Phase 3 audit entry cannot be changed; then a JV above the limit (maker refused, second accountant approves, posts JV-…-000003), a maker-checker stock adjustment, simultaneous requests (one request) and an application audit entry all work; `db:verify` 27 / 27 | ✅ |
| Backup → restore after `…001100`: audit entries, approvals and the registered key hash restored; forged audit insert still refused, the application's keyed write still accepted | ✅ |
| `db:verify` on the E2E database after the browser run | ✅ 27 / 27 |

## Phase 5 — completed and merged (23-12-2026)
PR #4, merge commit `fad05b8`; both CI jobs passed on `main`. As worked:

Branch `phase-5` from `main` @ `712fded`; one draft PR; owner review after every step; no step starts before both CI jobs pass on the previous one. Plan: docs/PHASE5_PLAN.md (§15 lists the steps). Not authorized: merging, Phase 6, production deployment or migration, selecting or activating an SMS provider (log-only driver in every environment).

| Step | Commit | Delivered |
|---|---|---|
| 0 | `d01ce58` | Docs: Phase 4 completed and merged; approved Phase 5 plan added as docs/PHASE5_PLAN.md |
| 1 | `dea9414`, `38688cf` | Migrations `20261220000000_phase5_enums` and `20261220000100_phase5_engine_rules` (docs/DATABASE.md §12): new approval types and journal sources; 1250 / 2300 lines need the rep and come only from SR/DSR documents (engine + database); `dms_may_decide` = `canDecide` for the new types (`sr:APPROVE` + `accounting:APPROVE`; `salary:APPROVE`); permission modules `salary` and `field_collections` granted additively by the seed; account 6860 SR/DSR Cash Shortage Write-off. Salaries Payable line rule held for the owner's decision; **approved 17-12-2026** with decision S1 (salary accounts, option B — implemented in Step 6) |
| 2 | `5809af7` | **Approved 17-12-2026** (with the seven reported interpretations). SR management (plan M1, P5-Q2–Q5, B1, B5, B6). Migration `20261220000200_phase5_sr_management` (docs/DATABASE.md §12). **Areas** (`/sr/areas`, `sr:EDIT`): unique ignoring case and spacing, renamed, deactivated, never deleted; an inactive area cannot be given to a new rep or customer; customers keep the legacy area text, set to the managed area's name; the customer import maps area text to an active managed area. **Rep profile** (`/sr/[id]`): area, supervisor (a DSR works under one active SR; an SR has no supervisor; an SR with DSRs cannot become a DSR), assigned customers, DSR team, linked login; deactivation refused while the rep has assigned customers, active DSRs, an SR Receivable or a Commission Payable balance. **Assignment** (customer page, `sr:EDIT`): one active SR/DSR per customer, reason required for every change, history with who and when, never deleted; the Walk-in Customer is never assigned. **Invoice rep (B6)**: stamped at posting from the customer's assignment, no manual choice (the form's SR/DSR field is removed; a `salesRepId` sent to the API is refused), checked again by the database; orders record the rep at save for information. **SR self-service (P5-Q5)**: a login linked to a rep sees only the customers assigned to that rep and their orders, invoices, collections and dues, and a dashboard of its own; every other page and API route refuses it (default deny; only the product catalogue is open); out-of-scope records answer "not found" |
| 3 | `6a82bc7` | **Approved 17-12-2026** (interpretations 1–4 and 6–9; interpretation 5 replaced by owner decision R1 — reversal of posted write-offs and offsets, to be built in Step 3R after the owner reviews docs/PHASE5_PLAN.md §18). Field cash (plan M2, B3, C1–C3, D1–D3, E1–E2, F1, O1). Migration `20261220000300_phase5_field_cash` (docs/DATABASE.md §12). **Office collections (D3)**: the SR/DSR is the customer's active rep, set automatically; manual input refused (API and database). **Field collections** (`/sr/field-collections`, entry `field_collections:CREATE`, a Sales Representative only for own assigned customers): saved PENDING with the customer's rep; changes no balance; posted by another user with `sr:POST` (C2) — posting creates a receipt with no money account (journal SR_COLLECTION: Dr 1250 SR/DSR Receivable (rep), Cr the customer) and allocates it as a Phase 3 collection; blocked when the customer's rep changed since entry (D1, the attempt audited); a pending entry is cancelled with a reason by its creator or an `sr:POST` user (E2). **Deposits** (`/sr/deposits`, `sr:POST`): Dr the cash / bank account, Cr 1250 (rep), at most the cash held. **Reversals** of field collections and deposits: `sr:APPROVE` + `accounting:APPROVE`, reason; up to the approval limit directly, never by the poster (F1, D2); above it an approval request decided by another approver (the poster may approve another user's request, O1); every refused attempt audited; a field collection is reversed only while the rep still holds the cash. **Shortage write-offs** (`/sr/write-offs`: Dr 6860, Cr 1250) and **commission offsets** (`/sr/offsets`: Dr 2300, Cr 1250): requested with `sr:POST`, posted only when another approver approves (`/sr/approvals`), limits checked again at approval. 1250 per rep never below zero (database). **Rep statement** on `/sr/[id]` (1250 or 2300, from journal lines). Tests: `tests/integration/phase5-field-cash.test.ts` (14), `tests/e2e/phase5.spec.ts` (+3) |
| 3R | `bfba9ee` | **Approved 17-12-2026** (incl. the `db:verify` check (c) difference: current permissions not re-checked). Owner decision R1 with the §18.3 decisions (docs/PHASE5_PLAN.md §1.4c, §18). Migrations `20261220000400_phase5_sr_adjustment_reversal_enums` and `20261220000500_phase5_sr_adjustment_reversals` (docs/DATABASE.md §12). A posted shortage write-off or commission offset is reversed only by a separate document (`SWR-` / `COR-`); the original row, its journal lines and its date never change. Mirror journal (source REVERSAL), dated by the Phase 4 D8 rule. Reason required; `sr:APPROVE` + `accounting:APPROVE`; ≤ `posting.journalApprovalThreshold` direct, never by the original poster (the approver whose decision posted it; the requester is not barred); above it an approval request decided by another user with both permissions (O1 preserved); refused while the rep is inactive; reversed at most once; every attempt and outcome audited (`REVERSE`, `REVERSE_REQUESTED`, `REVERSE_REJECTED`, `REVERSE_REFUSED`). Database: guard on the reversal table, `dms_may_decide` extended, and a commit-time guard that a REVERSAL of a field-collection receipt, deposit, write-off or offset entry is recorded by its document (the Phase 2–3 equivalent is a Phase 6 open item). UI: Reversal column on `/sr/write-offs` and `/sr/offsets`; new types in `/sr/approvals`. `db:verify`: 3 new checks (30). Tests: `tests/integration/phase5-adjustment-reversals.test.ts` (12), `tests/e2e/phase5.spec.ts` (+1); `verify-ledgers.test.ts` check count 27 → 30 |
| 3R evidence | `7572c07` | **Approved 17-12-2026.** Owner approval of 17-12-2026 (audit evidence). Each new `REVERSE`, `REVERSE_REQUESTED` and `REVERSE_REJECTED` audit entry of a write-off / commission offset reversal stores `after.authorization`: the acting user's ID, the action time, the exact `posting.journalApprovalThreshold` in force and whether the user held `sr:APPROVE` and `accounting:APPROVE` (and is Super Admin). It is read in the acting transaction with the database functions the reversal guard uses. On the request path the `REVERSE` entry holds the approver's snapshot. Audit entries stay immutable (`audit_immutable`); older entries are not backfilled. No migration; reversal behaviour unchanged; `db:verify` unchanged (30). Tests: `phase5-adjustment-reversals.test.ts` +3 (15) |
| 4 | `0123c05`, `96b55d7` | **Approved 17-12-2026** (including the G2 cash-refund correction `96b55d7`: commissionable value = max(0, min(A − F, N − C)), F = cash refunds only; docs/PHASE5_PLAN.md §19). Commission (plan M3, P5-Q6, P5-Q8, B3, B5, B6, C1, §19 G1–G9 approved 17-12-2026). Migration `20261220000600_phase5_commission` (docs/DATABASE.md §12). **Rules** (`/sr/commission/rules`, `sr:EDIT`, audited): one rate per SR / DSR or a default per rep type, effective dates, basis NET_COLLECTED_SALES; no overlap (database, advisory lock); the rep's own rule wins over the default; a rule a submitted / posted statement used is never changed or deleted, only ended once, not before its last used date; a rep's own rule may not be added over dates such a statement already calculated with another rule. **Statements** (`/sr/commission`): one per rep and month, calculated with `sr:POST` only after the month has ended (Asia/Dhaka), in month order, one open at a time. Per invoice of the rep stamped at posting: commissionable value = min(A, N − C) (A = live allocations by allocation date, a reversed collection removed on the reversal date; N = subtotal − invoice discount; C = posted return credit) — delivery charge, VAT and round-off never count (G1); returns lower it only when they take back collected goods value (G2). A line = the change of that value on a date, at the rule in force on that date (G3), base × rate ÷ 100 half up (G9); earlier dates nobody counted become prior-period lines (G4); no rule for a date with a base → refused naming the rep and dates (G5). Each statement stores the events it counted, so every posted statement recomputes. Submitted with `sr:POST` (the submitter is the maker); approved in `/sr/approvals` by another user holding `sr:APPROVE` + `accounting:APPROVE`, which posts it: journal COMMISSION dated the month's last day, Dr 6800 / Cr 2300 (rep), a negative statement posts the mirror, a zero statement no journal; locked period refused. Rejected → draft. Posted statements, lines and events never change. **Payments** (`/sr/commission/payments`, `sr:POST`): Dr 2300 (rep) / Cr the money account, part payments, never above the rep's Commission Payable (service and database), overdraw policy, period lock; reversal of a payment not implemented (open item). **Allocation date (G8)**: `sales_payment_allocations.allocatedOn` (nullable); new allocations record their date (the collection's date, or today for a later credit allocation); legacy rows keep NULL = the collection's date. Raw REVERSAL of a statement's or payment's journal refused (database). Self-service: own statements and payments only; rules hidden. `db:verify`: 6 new checks (36). Tests: `tests/unit/commission-calc.test.ts` (7), `tests/integration/phase5-commission.test.ts` (18), `tests/e2e/phase5.spec.ts` (+2); `verify-ledgers.test.ts` 30 → 36; the R1 `db:verify` test in `phase5-adjustment-reversals.test.ts` now earns commission through a real posted statement instead of a plain test journal (the new 2300 reconciliation would report a plain journal) |
| 5 | `48930cb` | **Approved 18-12-2026.** Targets and performance (plan M4, P5-Q10, B8; docs/PHASE5_STEP5_PLAN.md, owner decisions T1–T15 and U1–U5 of 17-12-2026). Migration `20261220000700_phase5_targets` (docs/DATABASE.md §12): the Phase 1 table `sales_targets` gains note / created / updated fields, whole-month and amount ≥ 0 checks, a guard (never deleted; rep and month never change; written only by `sr:EDIT` users; a new target only for an active rep; frozen once the rep's commission statement for the month is POSTED, checked on write and again at commit, both share-locking the statement row) and `dms_no_truncate`. **Shared query layer** `src/server/modules/sr/posted-activity.ts` (T13): the two Step 4 commission queries moved verbatim (SQL text byte-identical); commission output compared before and after on every commission test fixture (35 normalized `computeStatement` results, identical) — commission behaviour unchanged. **Achievement** (`src/lib/target-calc.ts`, never stored): sales = goods value after discounts of invoices dated in the month − invoice reversals and returns dated in the month (T1, T2); collections = allocations dated in the month to the rep's invoices, whoever collected − collection reversals dated in the month (B8, C1, T2); returns and refunds never reduce collections; each document on its own date (U1); % half up to 2 decimals, "—" for a zero target, negatives shown (T10, T15, U2). **Targets** (`/sr/targets`, API `/api/v1/targets`): set / edit with `sr:EDIT` (Super Admin, Admin, Manager, Sales Manager; not the Accountant), no approval (T3, T3b); any unfrozen month (T6); one per rep and month; never deleted, zero instead (T5); inactive reps get no new target but keep and may edit existing unfrozen ones (T8, U4); optimistic version check against lost updates; drill-down to the invoices, returns and receipts behind each figure; a "Targets — last 12 months" card on the rep page; SR self-service sees only its own rep, read-only (T7). **CSV export** (`sr:EXPORT`, scoped) audited as `EXPORT` with filters and row count, no exported data (T12, U3); list and CSV at most 24 months per request (U5). `db:verify` 36 → 38 (target shape; the database protections are in place). Tests: unit `target-calc`, integration `phase5-targets` (19), E2E +2. Dashboard widget stays in Step 9 (T12). |
| 6a | `5acb43f` | **Approved** (owner confirmed on 22-12-2026). Staff and salary foundation (docs/PHASE5_STEP6_PLAN.md, owner decisions S1–S15, C1–C7, P1–P7, Q1–Q4, corrections 4a and 4b / Option A of 19-12-2026). Migrations `20261220000800_phase5_salary_enums` (approval types SALARY_SHEET_REVERSAL, SALARY_PAYMENT_REVERSAL) and `20261220000900_phase5_staff_salary`: 6100 becomes system account SALARIES_EXPENSE (code, name, balance unchanged); 2410 Salaries Payable (Payroll) PAYROLL_PAYABLE seeded, employee required on every line, posted only by salary documents and their reversals (engine + database), never by vouchers, expenses or income; employees gain department, exit date and created / updated by, are never deleted, and the legacy `nid` / `salary` columns are never written, changed or read (S13: Prisma global omit `src/lib/legacy-omit.ts`, explicit selects, a source scan test); salary tables (structures and components, sheets, editors, lines and components, payments, sheet and payment reversals) with database guards and commit checks for the maker-checker rules (S7, S10b), month closed before approval (P7), approval request integrity (P4), overpayment, paid sheets not reversed, Q2 (no structure for an employee inactive without an exit date); `dms_may_decide` and `canDecide` gain the two reversal types (`salary:APPROVE`). No salary services or pages yet (6c onwards). `db:verify` 38 → 47 (problems name documents and employee codes, never amounts). Tests: `phase5-salary-foundation.test.ts` (29); count pins in `verify-ledgers`, `phase5-targets` (47) and `auth` (CoA 48) |
| 6b | `5acb43f` | **Approved** (owner confirmed on 22-12-2026). Employee profiles and P2 (Option A). Migration `20261220001000_phase5_employee_exit_date`: an employee is made inactive, or inserted as inactive, only with an exit date, and an inactive employee's exit date is not cleared (`DMS_EMPLOYEE_EXIT_DATE_REQUIRED`); employees already inactive without an exit date are kept exactly as they are (no exit date inferred) and listed once, by id, in the immutable `employee_p2_legacy_inactive`; the S13 guard body is otherwise unchanged. **Staff pages** (`/staff`, `/staff/new`, `/staff/[id]`; `staff:VIEW` / `CREATE` / `EDIT`; the Staff menu stays hidden until `DELIVERED_PHASE = 5`): list with search, status / kind filters, sorting and paging; profile form (department, exit date, no NID, no salary); Deactivate asks for the exit date and a reason; Reactivate keeps the exit date; an SR/DSR's name, mobile, designation and status are read-only with a link to the SR/DSR page; login link for other staff; history from the audit log. API `/api/v1/employees` (an unknown field such as `nid` or `salary` is refused). **SR/DSR**: the rep dialog asks for the exit date when the rep is made inactive; the service and API validate and store it; Step 2 deactivation rules run first, unchanged. `db:verify` check 8 now also reports an inactive employee without an exit date that is not a recorded legacy row (still 47). Tests: `phase5-employee-profiles.test.ts` (15); five existing deactivation calls now pass an exit date (assertions unchanged). **Final 6a/6b audit (20-12-2026), fixes with regression tests:** (1) the SR/DSR page refused an exit date before the employee's join date only in the database (an internal error): now a field error; (2) the SR/DSR page's P2 check also follows the employee's own status (a rep and employee status out of step no longer reaches the database guard); (3) the database's `DMS_EMPLOYEE_EXIT_DATE_REQUIRED` refusal (e.g. a race between the staff and SR/DSR pages) is shown as the readable rule instead of an internal error; (4) on the staff page nobody links or unlinks their own login, because S10b and Q3 recognise a user's own salary through that link (another `staff:EDIT` user does it). Not changed (outside 6a/6b, reported): the SR/DSR page's login link (Step 2) has no such self-link rule; the shared database-rule message pattern in `toAppError` keeps Prisma's closing backtick on the existing mapped rules |
| 6c | `727be62` | **Approved 21-12-2026** (with the final audit corrections: row *6c audit* below). Salary structures, monthly sheets, approval = posting and whole-sheet reversal (docs/PHASE5_STEP6C_PLAN.md; owner decisions OD-1–OD-6 of 20-12-2026). Migration `20261220001100_phase5_salary_sheet_rules` (OD-1, additive; replaces no 6a / 6b object): `dms_salary_user_on_sheet()` and two triggers refuse a sheet reversal written by, or a `SALARY_SHEET_REVERSAL` approval decided by, a user whose linked employee has a line on the sheet (`DMS_SALARY_OWN_LINE`). **Structures** (`/salary/structures`, `salary:CREATE`): first day of a month, gross and recurring allowances / deductions (> 0, at most 2 decimals, never rounded), one per employee per month, locked once a submitted or posted line uses it, no delete; Q2 asks for the exit date first. **Sheets** (`/salary`, `/salary/[id]`): one non-reversed sheet per month, generated during or after the month (advisory lock + unique index); one line per employee eligible by join / exit date with a structure in force (gross and recurring components copied), full gross with no proration; lists *Not included — no salary structure* (S5) and *Not included — check join / exit date* (OD-6, display only). Draft edits are one-time components only (an adjustment names an earlier posted sheet), net ≥ 0; Recalculate previews and applies changes and keeps one-time components; Submit refuses a stale draft (`SHEET_STALE`), a missing eligible employee (`SHEET_INCOMPLETE`, OD-3) and an all-zero sheet (`SHEET_ALL_ZERO`, OD-4). Makers = creator, every editor, every submitter and every recalculator, also after a rejection (OD-2, via 6a's `dms_record_salary_editor`). **Approve = post** in one transaction through Approvals (`decide()`): another user with `salary:APPROVE` + `approvals:APPROVE`, not a maker, without an own line (S10b), only after the month ends (P7: "Salary for {Mon YYYY} can be approved from {DD-MM-YYYY}."), and only while the sheet still matches its month (a stale line or a missing eligible employee refuses the approval; OD-3); journal SALARY dated the month's last day, Dr 6100 / Cr 2410 per employee with net > 0; any failure leaves the sheet SUBMITTED and the request PENDING, audited `APPROVE_REFUSED`. Reject (note required) → draft; the rejected request stays. **Whole-sheet reversal** (`salary:APPROVE`, reason): refused once any payment was recorded (P3); at or below `posting.journalApprovalThreshold` direct, never by the original poster; above it a `SALARY_SHEET_REVERSAL` request (entity `SalarySheetReversal`, entity id = sheet id) decided by another user (O1: the poster may approve); a user on the sheet never reverses it directly and never approves its request, but may ask for one above the threshold (OD-1); D8 date; the month is free for a new sheet afterwards; every attempt audited with authorization evidence. **Privacy:** salary requests are listed only on `/salary/approvals` (left out of the general approvals lists), notified only to users who may decide them (and Super Admin); reasons and payloads carry sheet number, month and employee count only; every salary endpoint needs `salary:VIEW` (SR self-service refused); `/staff/[id]` shows a salary section only to `salary:VIEW` holders. Menus stay hidden. `DMS_SALARY_*` database refusals map through `toAppError` (a dedicated pattern; the shared pattern unchanged). `db:verify` still 47: the OD-1 rule extends the existing sheet-reversal check and the protection check (the plan expected a 48th check; merged instead, no duplicate check; a test writes both OD-1 cases past the triggers and the merged check reports each). **Known limitation (OD-5):** until Step 6e, salary amounts are visible in the general journal, ledger, statements and the audit log to users who can read those — see the **mandatory deployment restriction** below the table. No payments, payslips or exports (6d onwards). Tests: `tests/unit/salary-calc.test.ts` (8), `tests/integration/phase5-salary-sheets.test.ts` (24 in `727be62`, 29 after the audit) |
| 6c audit | `12cd6e7`, `e5031fa`, `cf19f59` | **Approved 21-12-2026.** Final audit of 6c (docs/PHASE5_STEP6C_PLAN.md §12). No migration, no 6a / 6b change, no new business rule. Corrected: (1) OD-1 had also stopped an own-line user from *asking* for a reversal above the threshold — now only the direct reversal and the approval are refused (service, page; the triggers were already right); (2) OD-3 / stale rule re-checked at approval (`SHEET_STALE`, `SHEET_INCOMPLETE`: an employee who became eligible with a structure after submission could otherwise be left off a posted sheet); (3) a recalculation by the same user now moves the edit version (`calculatedAt`), so a form opened before it gets CONFLICT; (4) the unused `GET /api/v1/salary/employees` (not in the plan's API, called by no page, returned unused dates) removed; the structure picker gives id, code, name, status and the Q2 flag only, the structures list the employee's id, code and name only. Tests added: period lock → refused (service and database) → unlock through the existing workflow → one journal, retries change nothing; closed financial year (closed through the existing workflow) → refused, nothing recorded, reopening not supported (Phase 4: `DMS_FY_CLOSED_FINAL`), reject back to draft; OD-1 request by an own-line user; recalculation removing a line; S13 evidence key; `db:verify` reports OD-1 (a) and (b). Observations, not changed: a SUBMITTED salary sheet does not block locking or closing (plan §10.2: approvers reject it); **Phase 4:** closing a year with no income, expense or drawings writes no closing entry, which `db:verify`'s closed-year check then reports. **E2E test date (Phase 3, test-only):** `tests/e2e/phase3.spec.ts` filled a fixed delivery date 20-12-2026; from 21-12-2026 the app correctly refused it ("Delivery cannot be before the order date") and the following login test hit the rate limit. The test now uses tomorrow's Dhaka date; no application change. Verification (21-12-2026): unit + integration **678 / 678** (62 files; 673 before the audit + 5 new 6c tests), E2E **54 / 54**, typecheck, lint and build clean, `db:verify` **47 / 47** (fresh install, upgrade and the E2E database), migrations **35** in order with the existing unchanged, clean install (deploy, status, schema diff empty, seed twice) and upgrade (every migration before 1100 on a seeded database, then 1100: row counts unchanged, both triggers added, schema equal to the clean install) on scratch databases since dropped, `npm audit` 0 vulnerabilities, secret scan of the diff clean |
| 6d | `2a05c99`, `d3d9ace`, `7e09c95` | **Approved 21-12-2026** (with the database race fix: row *6d race fix* below). Salary payments, Pay sheet, unpaid salary and payment reversal (docs/PHASE5_STEP6D_PLAN.md; OD-7–OD-10 of 21-12-2026). No migration in these commits: the 6a database rules are used as they are. **Payments** (`salary:POST`): one posted sheet line, partial or full, never above the line's unpaid net (S6), dated from the month's last day to today, never the recorder's own salary (S10b), active cash / bank account, period lock and closed year through the engine, the Phase 4 overdraw policy unchanged (override audited with the document label only); `SLP` number; journal `SALARY_PAYMENT` Dr 2410 / Cr money account naming the employee; audit `PAY` with authorization evidence. **Pay sheet** (OD-9): every line's full unpaid amount, one account / date / reference, own and fully paid lines skipped with a notice, one overdraw check on the total, all or nothing; audit `PAY_SHEET` + one `PAY` each. **Unpaid** (OD-10): paid / reversed / unpaid derived from payments and reversals (never stored) on `/salary`, `/salary/[id]`, `/staff/[id]` and the Unpaid view of `/salary/payments`; the formal report and CSV are 6e. **Payment reversal** (`salary:APPROVE`, reason): at or below `posting.journalApprovalThreshold` direct, never by the recorder (P5) or the payee's login (Q3); above it a `SALARY_PAYMENT_REVERSAL` request (entity `SalaryPayment`), which the recorder (Q1) and the payee's login (OD-7) may ask for; the approver records the reversal in the approval's transaction; D8 date; `SPR` number; mirror journal; the line is unpaid again and the sheet stays posted (P3). **Record-level decision check** (parent §4.5.1): `decideApprovalIn` refuses the recorder and the payee's login for this type only (approve and reject), mirroring `dms_may_decide`; Approve / Reject hidden for them on `/salary/approvals` and `/salary/payments/[id]`; notifications only to users who may decide. **Found:** the 6a database does not serialize a payment against a concurrent whole-sheet reversal (line lock vs sheet lock); the services now take the sheet row `FOR SHARE` first, so the application path is safe; the owner then approved the database-level fix (row *6d race fix*; plan §13). A 6a test assertion now expects the app's Q3 refusal and also checks the database's refusal by direct SQL. OD-5 / OD-8: the deployment restriction below covers payments. Tests: `tests/integration/phase5-salary-payments.test.ts` (24) |
| 6d race fix | `5c965f8` | **Approved 22-12-2026.** Implemented 21-12-2026. Owner-approved database fix for the race found in 6d (plan §13). Migration `20261221000100_phase5_salary_payment_sheet_lock` (forward-only, additive; replaces no earlier object): trigger `salary_payments_a_sheet_lock` takes the payment's sheet row `FOR SHARE` before the 6a guard runs, so a payment and a whole-sheet reversal serialize in the database as well as in the services; the second refuses (`DMS_SALARY_INVALID` for the payment, `DMS_SALARY_SHEET_PAID` / P3 for the reversal). `db:verify` still 47: the staff and salary protection check also requires the new trigger. Two tests write both sides past the services, prove the second writer waits on the sheet lock and is then refused, and fail when the migration is absent. Upgrade checked on a scratch database (35 migrations + seed, then the new one: db:verify 47/47). Tests: `phase5-salary-payments.test.ts` (26) |
| 6e | `b42dc62`, `784cf9e` | **Approved 22-12-2026.** Implemented 22-12-2026. Salary masking, salary reports, exports, payslip and sheet print (docs/PHASE5_STEP6E_PLAN.md; OD-11–OD-14 of 22-12-2026). No migration, schema, seed, permission or grant change: the 6a function `dms_is_salary_entry()` is the one classification rule. **Masking** (`src/server/modules/salary/masking.ts`; follows `salary:VIEW`, never role names, so custom roles are masked too; done on the server before rows reach the page, the JSON API or the CSV): **General Ledger and Cashbook** (R1, R2) — every salary line of the account on one date becomes one `Salary — restricted` row with that date's debit and credit totals and no entry number, document, memo, party or employee; running balances are recomputed, so every balance, total, opening and closing equals the unmasked figures; non-salary rows (including non-payroll 6100 lines) are unchanged; salary viewers see the ledger as before, with links to the sheet / payment. **Dashboard** recent transactions (R3) — salary entries collapsed per date and kind, entry number `—`. **Audit-logs viewer** (R4, OD-13) — for salary entities (`SalarySheet`, `SalarySheetReversal`, `SalaryStructure`, `SalaryPayment`, `SalaryReport`) and `JournalEntry` entries of salary journals, record id and before / after read `Salary — restricted`; time, user, action, entity type and IP stay; nothing is hidden or removed. Statements with totals only (R5) unchanged. **Cash Flow** (OD-11): salary payments and their reversals are operating "Salaries paid". **Accepted residual risk Q4**: a date / account with a single salary payment shows an aggregated row equal to it (no identity or document data); tested by name. **Reports** (`/salary/reports`, `GET /api/v1/salary/reports/[report]`; `salary:VIEW`, CSV `salary:EXPORT`, audited `EXPORT` entity `SalaryReport` with filters and row count; at most 24 months): SR1 Salary payable (unpaid) as at a date, total checked against the 2410 balance (also per employee); SR2 payment history with reversals; SR3 employee salary history with structures; SR4 allowances and deductions of posted sheets; SR5 6100 payroll vs non-payroll per month plus year-end close, checked against the 6100 ledger, with the non-payroll documents listed (S12, C5). **SR6** employee list CSV on `/staff` (`staff:VIEW` + `staff:EXPORT`, profile columns only, audited `EXPORT` entity `Employee`). **Payslip** `/salary/payslips/[lineId]` and `GET /api/v1/salary/payslips/[lineId]` (`salary:VIEW`, S14; OD-12: lines of posted sheets with net > 0) and **sheet print** `/salary/[id]/print` (`salary:VIEW` + `salary:PRINT`), both browser print in the `(print)` group; links on `/salary/[id]`, `/salary/payments/[id]`, `/staff/[id]` and SR3. No legacy NID / salary field is read (S13 scan passes). **Nav** (OD-14): Staff gains children Employees and Salary (`salary` module); the section stays hidden while `DELIVERED_PHASE` = 4. Tests: `phase5-salary-masking.test.ts` (15), `phase5-salary-reports.test.ts` (21); fixture `tests/salary-6e-fixture.ts`. E2E for masking and reports is Step 6f |
| 6f | `214ca19` | **Approved 22-12-2026.** Implemented 22-12-2026. E2E, endpoint walk, regression, clean install and upgrade, security scan, dependency audit and Step 6 documentation (docs/PHASE5_STEP6F_PLAN.md; OD-15, OD-16 of 22-12-2026). No migration, schema, seed, permission or application code change. **Dependency (OD-15):** `overrides.mysql2 = 3.27.0` (GHSA-f763-mv98-7rv9 in `mysql2` ≤ 3.24.6, pulled in by the Prisma 7.10.1 CLI, a devDependency the application never loads); Prisma CLI `generate`, `migrate deploy`, `migrate status`, `migrate diff` and seed re-run on a scratch database; `npm audit` 0. **Endpoint walk** (`tests/integration/phase5-salary-endpoint-walk.test.ts`): every `GET` route under `src/app/api/v1` found by scanning the file tree (127 today, so a later route is walked too), called as Manager, Sales Manager and an accounting-only custom role on the 6e salary fixture, with salary ids in every dynamic segment, every report key and CSV: 5,679 calls; every answer is a refusal or free of salary identity and document data (employee name / code / id outside the staff profile and audit endpoints; sheet, line, payment, reversal, structure and salary journal ids and numbers; payment reference; legacy NID / salary values). Checked to fail when masking is switched off. **E2E** (`tests/e2e/phase5z-salary.spec.ts`, 12 tests; the name sorts after `phase5.spec.ts`, whose users it needs): E1 Manager creates employees, Deactivate without an exit date refused; E2 Accountant structures, sheet for the previous Dhaka month, submit, the maker has no Approve; E3 Admin approves = posts; E4 partial and full payment; E5 above the threshold the recorder sees only Request reversal, below it the recorder has no reversal, another Admin reverses; E6 payslip; E7 sheet print with `salary:PRINT`, refused to a `salary:VIEW`-only custom role; E8 SR1 total = 2410 balance, CSV download; E9 Manager's cashbook one `Salary — restricted` row, closing balance equal to the Accountant's; E10 Manager's audit viewer restricted; E11 Sales Manager, Data Entry and SR refused on salary pages, payslip and print. Test-only: before this spec the per-address login counter in the E2E database is cleared, as if the 15-minute window had passed (the phase 1–5 specs use all 30 sign-ins from 127.0.0.1; the limit is unchanged and tested in `auth.test.ts`); a first sign-in's session is reused. **Clean install and upgrade** on scratch databases (since dropped): clean — deploy, status, schema diff empty, seed twice, `db:verify` 47 / 47; upgrade — Step 5 (`48930cb`, 31 migrations) with data (non-payroll 6100 expense and voucher, a legacy employee with NID / salary values, an inactive employee without exit date) → Step 6 head: 36 migrations, schema diff empty, seed twice, `db:verify` 47 / 47; 6100 / 2400 balances, legacy values (hash) and every table's row count unchanged except the seeded 2410 account (+1 chart row), the four salary document sequences (+4) and 6100 marked system; no legacy value in the output. **Security scan:** see *Step 6 security notes* below; one pre-existing finding (OD-17). Verification (22-12-2026): Unit + integration **741 / 741** (66 files; 740 + the endpoint walk); E2E **66 / 66** (54 + 12); typecheck, lint and build clean; `db:verify` **47 / 47** on the test and E2E databases and both scratch databases; migrations **36** in order, existing unchanged; `npm audit` 0; secret scan clean |
| 7a | `23fcc86` | **Approved 22-12-2026.** Implemented 22-12-2026. Messaging foundation (docs/PHASE5_STEP7_PLAN.md §8 row 7a, §13; OD-18 – OD-24 accepted 22-12-2026). Migrations `20261222000100_phase5_messaging_enums`, `20261222000200_phase5_messaging` (docs/DATABASE.md §12): customer opt-out flags, six default templates, `sms_logs` as the guarded outbox and delivery log, `message_batches`. Outbox (`enqueueMessages`, savepoint: a refused message never fails the posting), SMS log-only driver, SMTP driver (`nodemailer` 10.6.10, OD-18), worker `npm run worker` (row lock, back-off, FAILED after 5, stale reclaim, audit of failures and start / stop only, OD-23), new notification settings, invoice settings read-only (OD-22). `db:verify` 47 → 49. No event wired yet (7b). vitest **777 / 777** (70 files), E2E **66 / 66**, `db:verify` 49 / 49 on the test and E2E databases; upgrade of a copy of the Step 6 E2E database (36 → 38 migrations, schema diff empty, seed twice, 49 / 49, data counts unchanged); the pre-check refuses an `sms_logs` holding rows |
| 7b | `e53d351` | **Approved 22-12-2026.** Implemented 22-12-2026. The three events and their settings (docs/PHASE5_STEP7_PLAN.md §8 row 7b, §14). Payment received → customer, queued in the collection's transaction for office and posted field collections (not for a payment at sale; never the Walk-in Customer), honouring the switches and the customer's opt-out. Low stock → staff who can view stock, queued with the in-app notice after commit. Due reminders: preview / queue / batch-list API (`messaging:CREATE` + `customers:VIEW`, SR self-service refused), filters, skip reasons, `MSG-` batches of at most 500 customers, audit with counts only. Templates page `/messaging/templates` and API (`messaging:EDIT`, placeholders checked, preview, SMS parts, audited before / after). Customer opt-out switches on the customer form. No migration. vitest **791 / 791** (71 files), E2E **66 / 66**, `db:verify` 49 / 49 on the test and E2E databases |
| 7c | `853534c` | **Approved 22-12-2026.** Implemented 22-12-2026. Messaging screens (docs/PHASE5_STEP7_PLAN.md §8 row 7c, §15). Delivery log with masked recipients, filters, detail and audited CSV (`messaging:VIEW`); retry of a FAILED message (`messaging:CREATE`, OD-21; refused after an opt-out or while e-mail is not configured); due-reminder screen with preview, confirmation and batch page; channel status in Settings → Notifications. Fixed a 7b defect: empty reminder filters. No migration. vitest **799 / 799** (72 files), E2E **73 / 73**, `db:verify` 49 / 49 |
| 8a | `0977f87` | **Approved 22-12-2026.** Reports foundation (docs/PHASE5_STEP8_PLAN.md §6 row 8a, §11). Library audit (P5-Q13, §2): `write-excel-file` 4.1.21 and `pdfkit` 0.21.0 chosen; `exceljs` and `xlsx` rejected for advisories; font Hind Siliguri (OFL). One report service for screen, CSV, XLSX, PDF and print; catalogue; seven sales reports; CSV escaping fix; audit and limits on the nine older CSV exports. No migration. vitest **816 / 816** (74 files), E2E **76 / 76**, `db:verify` 49 / 49 |
| 8b | `308a831` | **Approved 22-12-2026.** 17 reports: collections, receivables, gross profit, stock, purchases, supplier dues (docs/PHASE5_STEP8_PLAN.md §12). Phase 3 defect fixed: ageing on a past date no longer counts later payments, returns and reversals. No migration. vitest **829 / 829** (75 files), E2E **77 / 77**, `db:verify` 49 / 49 |
| 8c | `8ba2eb7` | **Approved 22-12-2026.** 8 reports: SR/DSR balances, statement, deposits, write-offs, offsets, commission, targets, delivery log. Excel and PDF for registers, statements and salary reports; payslip PDF (docs/PHASE5_STEP8_PLAN.md §13). No migration. vitest **843 / 843** (77 files), E2E **78 / 78**, `db:verify` 49 / 49 |
| 8d | `db64e44`, `b1c6882` | **Approved 22-12-2026.** Reports reconciled with the ledger and timed on two years of synthetic trading (`npm run test:scale`); endpoint walks for no session, no permission, SR self-service and inside Excel / PDF files; security scan (docs/PHASE5_STEP8_PLAN.md §14). Defect since Phase 2/3 fixed: postings at the same moment could end in a deadlock error; lock order corrected and the promised retry built. No migration; missing indexes put to the owner as OD-31. vitest **848 / 848** (79 files), scale **53 / 53**, E2E **78 / 78**, `db:verify` 49 / 49 |
| OD-31 | `a023c38` | **Approved 22-12-2026.** Migration `20261222000300_phase5_document_indexes`: six indexes, nothing else (docs/PHASE5_STEP8_PLAN.md §15). vitest **848 / 848**, E2E **78 / 78**, `db:verify` 49 / 49, 39 migrations in order |
| 9a | `fd45e65`, `fafd1fd` | **Approved 22-12-2026.** docs/PHASE5_STEP9_PLAN.md §10 (OD-32 – OD-34 accepted 22-12-2026). 8 new `db:verify` checks (field cash, assignments, opt-outs), parameter-logging warning at startup and in `db:verify` (P5-Q20), opt-out checked right before sending (OD-32). Defect fixed: database-stamped times were not UTC on a server with another time zone. No migration; OD-35 (truncate protection of six Step 3 tables) raised. vitest **869 / 869** (81 files), E2E **78 / 78**, scale **53 / 53**, `db:verify` 57 / 57 |
| 9b, OD-35 | `04ad6e1`, `245ff18` | **Approved 22-12-2026.** docs/PHASE5_STEP9_PLAN.md §11. Migration `20261222000400_phase5_no_truncate` (OD-35); dashboard band "SR & DSR — this month" (OD-34), own figures for SR self-service (M4), Sales Progress without targets (OD-33); `DELIVERED_PHASE = 5`: Staff, Reports and SMS & Email in the menu. vitest **881 / 881** (82 files), E2E **86 / 86**, scale **53 / 53**, `db:verify` 57 / 57 |
| 10 | — | Plan accepted 22-12-2026 (docs/PHASE5_STEP10_PLAN.md; OD-36 (a), OD-37 (a)). 10c not started |
| 10a | `bc85d45` | **Approved 22-12-2026.** docs/PHASE5_STEP10A_PLAN.md. Reversal of a commission payment (OD-36, OD-38 (a), OD-39 (a)); migrations `20261222000500_phase5_commission_payment_reversal_enum`, `20261222000600_phase5_commission_payment_reversals`; `db:verify` 57 → 58 |
| 10b | `04e5561` | **Approved 22-12-2026.** docs/PHASE5_STEP10_PLAN.md §10: upgrade from a real Phase 4 database, refused and broken upgrades, backup and restore, regression. One defect fixed: `scripts/restore.sh` now runs the seed when the backup is from an older version; test `restore-script.test.ts`. No migration |
| 10c | `c28a4c6` | **Approved 23-12-2026.** docs/PHASE5_STEP10_PLAN.md §11: security scan, every decision compared with code and tests, upgrade and production notes, plan "as built". Two small defects fixed (values of a failed query in the server's log; nonsense filters answered with 500). New tests: `phase5-database-protection`, `phase5-log-content`, `phase5-bad-input`, `e2e/phase5zzzzzz-*`. No migration in this commit |
| OD-40 | `bcc9502` | **Approved 23-12-2026.** docs/PHASE5_STEP10_PLAN.md §11.3. Migration `20261222000700_phase5_salary_editor_guard`: the editors of a salary draft are recorded only with the application's write key |


### Release / deployment restriction (OD-5) — lifted 22-12-2026 on the approval of Step 6f (OD-14)
**Lifted:** Step 6f was approved on 22-12-2026, so under OD-14 this salary restriction no longer applies. Unchanged: the Staff section, including the Salary item, stays hidden until Step 9 (`DELIVERED_PHASE`); PR #4 stays Draft; production deployment of Phase 5 is still not authorized. The text below is kept as the record of the restriction. *(Step 9b, 22-12-2026: shown.)*

Owner decision OD-5 (20-12-2026) keeps the salary masking in Step 6e; OD-8 (21-12-2026) extends this restriction to salary payments; OD-14 (22-12-2026) keeps it in force until Step 6f is approved. Step 6e (row *6e* above) implements the masking and was approved on 22-12-2026; the restriction stays until Step 6f is approved. Until Step 6e is implemented and approved by the owner, salary amounts are visible in the general journal, ledgers (including cash and bank ledgers, where payment journals name the employee), statements and the audit log to every user who can read those. Therefore, **until Step 6e is complete — these are release blockers, not options:**

1. **No real salary data** (structures, sheets, payments, amounts) in any production or shared database.
2. **No salary operation in production**: no structure, sheet, approval, payment or reversal.
3. **No salary menu for production users.** Step 6e adds a Salary item under Staff (OD-14), hidden with the whole Staff section while `DELIVERED_PHASE` is 4; it must stay hidden until Step 6f is approved.
4. **Branch `phase-5` / PR #4 is not deployed to production** and stays Draft.

Release checklist item (any future deployment): confirm Steps 6e and 6f are complete and approved, or that none of the salary features above is reachable or used.

### Step 6 security notes (Step 6f, 22-12-2026)
| Area | Result |
|---|---|
| Permissions | Salary is a separate `salary` module (B2, P5-Q19): seed grants Admin and Accountant only (Super Admin always). `staff` gives profiles only (no salary, no NID). Every salary route declares `salary:*` (list in the 6f scan); every salary page checks `pageAccess`; SR self-service refused by default. Custom roles follow the keys, never role names |
| Maker-checker | Sheet approver ≠ maker (S7, OD-2); no own line (S10b, OD-1); month ended (P7); payment recorder never pays own salary (S10b); payment reversal never by the recorder (P5) or the payee's login (Q3), who may only request above the threshold (Q1, OD-7); sheet reversal not after a payment (P3). Enforced in the services **and** the database (6a triggers, OD-1 and 6d race-fix migrations); tested |
| Masking | Readers without `salary:VIEW` get no salary identity or document data in General Ledger, Cashbook, their CSVs, dashboard or audit viewer (S11, P6, OD-13); balances unchanged. **Accepted residual risk Q4:** a date / account with a single salary payment shows that amount (no identity). Covered by the 6e tests, the endpoint walk (all 127 `GET` routes) and E2E |
| Legacy fields (S13) | `employees.nid` / `employees.salary` never selected, written, exported or logged: Prisma global omit, explicit selects, source scan test; database guard refuses writes |
| Exports and audit | CSVs through `csvResponse` (formula cells neutralised, BOM); salary report CSV needs `salary:EXPORT`, employee list CSV `staff:EXPORT`; each export audited `EXPORT` with filters and row count, no amounts or names in audit payloads |
| SQL | Step 6 application code uses Prisma parameters and tagged `$queryRaw` only; `…Unsafe` appears only in the seed (pre-existing) and in tests with fixed strings |
| Secrets | No secret, `.env` or credential file in the Step 6 diff or the working tree (pattern scan); test data synthetic |
| Dependencies | `npm audit` 0 after OD-15 (`mysql2` override, dev-only Prisma CLI path) |
| **Client address (OD-17, fixed by owner decision (a′); implementation `eb26e95` approved 22-12-2026)** | Found in 6f: `requestMeta()` (since Phase 1) took the client IP from the **first** `X-Forwarded-For` value, which any client can set — the per-IP login limit could be bypassed and the IP in login history / audit entries forged. **Fixed:** `src/server/http/client-ip.ts` takes the entry `TRUSTED_PROXY_HOPS` places from the right (environment variable, whole number 1–10, default 1; a wrong value stops the request); `X-Real-IP` is no longer read. Every reverse proxy must append the address it received the request from (README, *Security notes for going live*). **Limit:** under `next start` route handlers never see the socket address and Next.js keeps a client-sent header, so without a proxy the address can still be forged: direct exposure is not supported (README). Per-username limit and account lock unchanged. Tests: `tests/unit/client-ip.test.ts` (6), `tests/integration/auth-client-ip.test.ts` (4: forged entry ignored, the per-address limit holds across changing forged values, two hops, wrong setting refused); checked on a local server |

### Step 8 security notes (Step 8d, 22-12-2026)
| Area | Result |
|---|---|
| Permissions | Each report needs `reports:VIEW` and the view permission of its module; files `reports:EXPORT`, print `reports:PRINT`; older pages keep their own rights. Checked for six roles and every report, and by walking every API route without a session, without permission and as SR self-service (`endpoint-refusals.test.ts`) |
| Salary data | No salary identity or document in any answer, Excel or PDF file for users without `salary:VIEW` (`phase5-salary-endpoint-walk.test.ts` reads the files) |
| Files | Made in memory, never stored, `Cache-Control: no-store`, file name reduced to safe characters. Excel and CSV cells are values; formula starts are neutralised. The PDF writer loads only the font in the repository and makes no network request |
| Limits | 24 months; 10,000 rows (CSV, Excel), 2,000 (PDF, print); above that refused (OD-29) |
| SQL | Prisma parameters and tagged `$queryRaw` only; no `Prisma.raw` or `…Unsafe` in the report code |
| Audit | Every file is audited (`EXPORT`: report, format, filters, row count), never the data |
| Secrets | None in the Step 8 diff (pattern scan); names and numbers in tests are invented |
| Dependencies | `write-excel-file` 4.1.21, `pdfkit` 0.21.0 (OD-25), exact versions; `npm audit` 0 |

## Phase 6 — completed, merged 23-12-2026 (`8f6b098`)
| Step | Commit | Status |
|---|---|---|
| 1 | `bf7e170` | **Approved 23-12-2026.** Separate database roles, fixed search path (docs/PHASE6_PLAN.md §13, docs/DATABASE.md §13); test for CI corrected in `a91d496` |
| 2 | `2c5a395` | **Approved 23-12-2026.** No unlinked reversals, migration `20261224000000` (docs/PHASE6_PLAN.md §14, docs/DATABASE.md §14) |
| 2a | `e1d7d29` | **Approved 23-12-2026.** OD-50 (a): a reversal is the exact opposite of its original, migration `20261225000000` (docs/PHASE6_PLAN.md §15) |
| 3 | `ce683d3` | **Approved 23-12-2026.** Content-Security-Policy, HSTS, Next.js 16.5.3; no migration (docs/PHASE6_PLAN.md §16) |
| 4 | `cc03053` | **Approved 23-12-2026.** Attachments on five kinds of documents, backup and restore with files; migration `20261226000000_phase6_attachments`; `db:verify` 62 checks. Defect fixed: `backup.sh` ignored `BACKUP_DIR` and `BACKUP_KEEP` from `.env`. vitest 984 / 984, E2E 101 / 101 (docs/PHASE6_PLAN.md §17) |
| 5 | `af90a3e` | **Approved 23-12-2026.** 20 users at once (`npm run test:load`): OD-47 targets met after one fix, the audit log's filter lists are worked out by the database; no migration, no index. vitest 985 / 985, E2E 101 / 101, scale 53 / 53 (docs/PHASE6_PLAN.md §18) |
| 6 | `97ddd93` | **Approved 23-12-2026.** Encrypted backups with a copy away from the server, restore with comparison of key figures, warning after 26 hours, docs/DEPLOYMENT.md and `deploy/`, rehearsed on empty machines; no migration. Defects fixed: `db:generate` missing from the README; the seed demanded the first password in every update. vitest 990 / 990, E2E 101 / 101 (docs/PHASE6_PLAN.md §19) |
| 7 | `5331ae2` | **Approved 23-12-2026.** Upgrade from `fad05b8`, small and two-year books: every row identical, 62 / 62. Defect fixed (High): a small Excel file could stop the server; request bodies are now limited. No migration. vitest 999 / 999, E2E 102 / 102, scale 53 / 53 (docs/PHASE6_PLAN.md §20) |

## Decisions log
| Date | Decision |
|---|---|
| 15-12-2026 | Modular monolith on Next.js 16 + PostgreSQL + Prisma 7.10 (Prisma 8 still RC) |
| 15-12-2026 | TypeScript 5.9 (TS 7 native compiler deferred until ecosystem support is proven) |
| 15-12-2026 | Balances are derived from journal lines; only `inventory` (qty + weighted average cost) is stored running state |
| 15-12-2026 | Server-side sessions + argon2id instead of a third-party auth library |
| 15-12-2026 | Owner's business decisions approved; recorded in docs/PHASE1_PLAN.md §4 (warehouse delivery, VAT off, landed cost, AR credit balance for overpayments, walk-in customer, back-dated stock needs Admin approval, POST permission per role, net-collected-sales commission, local hosting, 7 roles, Excel/CSV import) |
| 15-12-2026 | Integrity rules are enforced in PostgreSQL (triggers and constraints), not only in application code, so even direct SQL cannot unbalance or edit posted books |
| 15-12-2026 | One live posting per document uses a partial unique index (a Prisma `@@unique` cannot express it because NULLs are distinct) |
| 15-12-2026 | Login rate limits stored in PostgreSQL (no Redis needed for a single-server install) |
| 15-12-2026 | Next 16 `proxy.ts` only checks that a session cookie exists; the real session check happens server-side in every page and API handler |
| 15-12-2026 | Restore is CLI-only (`scripts/restore.sh`), never from the browser, because it replaces all data |
| 15-12-2026 | Phase 2: purchase drafts carry a temporary `DRAFT-…` number; the gap-free document number is taken at posting, so cancelled drafts never leave gaps |
| 15-12-2026 | Phase 2: a stock adjustment posts in the same transaction as its approval (maker ≠ checker); other approvals only unlock the requester's own posting |
| 15-12-2026 | Phase 2: purchase reversal is allowed only when nothing depends on the purchase; otherwise corrections go through a return, which keeps the WAC history consistent |
| 15-12-2026 | Phase 2: purchase-return credit = supplier's net price, stock removed = landed value; the difference (unrecoverable capitalised costs) goes to Stock Loss |
| 15-12-2026 | Phase 2: imports re-validate inside the commit transaction and refuse if anything changed since the preview ("what you previewed is what is saved") |
| 15-12-2026 | Final review: own DD-MM-YYYY date field instead of the native date input or a date-picker library (no new dependency; the wire format stays YYYY-MM-DD) |
| 15-12-2026 | Final review: paisa allocation by largest remainder; partial returns rounded on the running total |
| 15-12-2026 | Final review: CI on GitHub Actions without any repository secrets |
| 15-12-2026 | Second review: overdraw control on the lowest future balance (not just today's), with row locks; default BLOCK |
| 15-12-2026 | Third round (owner): back-dated stock documents refused outright (Option A, strict form) instead of Admin approval; checked in the stock engine so no caller can bypass it |
| 15-12-2026 | Third round (owner): cash & bank opening balances imported with maker-checker approval; approval posts in the same transaction, as with stock adjustments |
| 15-12-2026 | Third round (owner): repository stays public; future commits use the GitHub no-reply e-mail address; history is not rewritten |
| 15-12-2026 | Fourth round (owner): negative stock impossible everywhere (no setting, no override, DB constraints); commit author is the GitHub username |
| 15-12-2026 | Fourth round (owner): every opening import needs independent approval; committed imports and posted party opening balances are frozen by triggers |
| 15-12-2026 | Migration names are fixed history: never renamed or edited; every new migration must sort after the latest one (at the time `20261217000400`; now `20261218000200`), enforced by a CI step |
| 15-12-2026 | Second review: Inventory protected in two layers (engine allowlist + commit-time DB rule), not only detected by db:verify |
| 15-12-2026 | Second review: purchases.costAllocation not back-filled for older purchases; recording a guessed basis would falsify the audit trail |
| 15-12-2026 | Phase 3: below-cost check uses the same paisa-rounded cost as the stock engine (`outCost`), so an approval given on a draft matches the posting exactly |
| 15-12-2026 | Phase 3: return credit and cost are shared by quantity on the running total, and the DB backstop checks the same per-unit limit (second migration) |
| 16-12-2026 | Owner: a sales return first reduces the invoice's outstanding amount; only the rest may be refunded in money, never more than was collected on the invoice (Walk-in rule Q9 kept). Enforced in the service and recomputed by the database at posting; a collection that funded a refund cannot be reversed |
| 15-12-2026 | Phase 3: stock counts reuse the Phase 2 adjustment approval (posting in the same transaction as the decision) instead of a second posting path |
| 16-12-2026 | Owner approved Phase 3 and it was merged (`7626619`). Owner approved the Phase 4 plan (docs/PHASE4_PLAN.md: D1–D20, M1–M7, C1–C6 as recommended) and authorized implementation on branch `phase-4` |
| 16-12-2026 | Phase 4 Step 9 (period lock, unlock, year-end close; migration `20261219000700_phase4_period_controls`): lock by `accounting:APPROVE`, forward only, refused while drafts or pending approvals are dated inside it; unlock and close requested and approved by two different Admins/Super Admins, each unlock approval applied once (`financial_year_unlocks`); a closed year never reopens and its entries cannot be reversed. Added close precondition: earlier years must be closed. A financial year can no longer be inserted already closed. The party opening-balance guard of migration 000600 was tightened: the figures must always equal the live opening-balance ledger lines |
| 16-12-2026 | Phase 4 Step 10 (plan §M9): 10 new `db:verify` checks (AR/AP control = sub-ledgers; Inventory = Σ qty × WAC; one journal per posted voucher/expense/income and no journal without its document; nothing recorded into a locked period after the lock; closed years zeroed and approved; unlocks approved; AR/AP only via journal vouchers; no voucher/expense/income lines on SR Receivable, Commission Payable or Inventory; JVs above the limit in force at posting, or on 3900, approved; party opening figures = ledger). Migration `20261219000800_phase4_verify_timestamps`: the database stamps journal entries, stock movements and lock changes with its own clock (Prisma used the app server's clock), so the lock check is exact. Dashboard: Expenses Today, Profit & Loss this month, Pending Accounting Approvals; every section is computed only for users allowed to see it, in `/api/v1/dashboard` as well as on the page (before, the API returned every section to any dashboard user) |
| 16-12-2026 | Phase 4 Step 11 (final verification): migration `20261219000900_phase4_no_truncate` (TRUNCATE refused on protected tables; test helpers switch the trigger off only to wipe test databases); `scripts/restore.sh` empties the schema inside its single transaction so it also recovers a half-applied upgrade; npm `overrides.effect = 3.22.6` for advisory GHSA-7589-6fvf-x4pw (instead of npm's suggested downgrade to Prisma 6). Upgrade, regression and security results in "Phase 4 test results" |
| 16-12-2026 | Owner approved database guards for the posted Phase 2 documents. Migration `20261219001000_phase4_document_guards`: posted purchases, purchase returns, supplier payments, stock adjustments and stock counts (and their lines and allocations) cannot be changed, deleted or truncated with plain SQL; a purchase or payment is marked reversed only after its journal entry is reversed; a stock adjustment posts only with an approved request decided by another user, a count only with its posted adjustment or no variance; drafts stay editable. Documented that the protection is not tamper-proof against the table-owning database role until Phase 6 |
| 16-12-2026 | Phase 4 final review — owner approved the approval-forgery and audit-log remediation. Migration `20261219001100_phase4_approval_audit_integrity` with a database write key: the application sets `DMS_DB_WRITE_KEY` in every transaction (`withTx`; `audit()` with the root client opens one), the database stores only its SHA-256 (`dms_app_key_hash()`, registered by the seed or `npm run db:register-write-key`, rotation with `DMS_DB_WRITE_KEY_PREVIOUS`), fails closed without it. Approval workflow rules and audit timestamps enforced in the database. Database-role separation stays in Phase 6 (owner: do not change the database user architecture now); CSP / HSTS stay in Phase 6. `requestApproval` returns the winning request when two arrive at once |
| 17-12-2026 | Owner merged Phase 4 (`712fded`), approved the Phase 5 plan (docs/PHASE5_PLAN.md, Final, corr. 1: P5-Q1–Q21, B1–B8, C1–C3, D1–D3, E1–E2, F1; O1 confirmed) and authorized Phase 5 implementation on branch `phase-5` (one draft PR, step-by-step owner review, no merge, no Phase 6, SMS log-only everywhere) |
| 17-12-2026 | Owner approved Phase 5 Step 1 and decided S1 (docs/PHASE5_PLAN.md §1.4b): existing 2400 Salaries Payable unchanged; new 2410 Salaries Payable (Payroll) for salary documents only, not usable by vouchers, expenses or income; 6100 Salaries & Wages becomes a system account (code, name, balance unchanged); salary journal Dr 6100 / Cr 2410 with the employee on every line; implemented in Step 6 |
| 17-12-2026 | Phase 5 Step 2 interpretations (reported for owner review): a login is an SR self-service account only when linked to an SR/DSR record (unlinked Sales Representative logins keep their Phase 1–4 access); linking needs `sr:EDIT`; self-service accounts are refused every page and API route that has not opted in (default deny; the product catalogue stays open; stock pages are refused because movements name customers); a customer created by an SR stays hidden from that SR until office assigns it; a reason is required for the first assignment too; an order records the customer's rep at save for information only; scoped filters are combined with `AND` so no filter can widen the scope |
| 17-12-2026 | Owner approved Phase 5 Step 2 (`5809af7`) and the interpretations reported with it; Step 3 (field collections, deposits, write-off, offset) started |
| 17-12-2026 | Phase 5 Step 3 interpretations (reported for owner review): (1) a field collection is its own document (`field_collections`) and becomes a Phase 3 receipt only when posted, so allocation, dues and refunds are unchanged; (2) `sales_payments.moneyAccountId` is nullable only for such receipts (database-checked); (3) requesting a write-off or offset needs `sr:POST`; (4) an approved write-off / offset posts on its own date, as Phase 4 journal vouchers do; (5) the plan defines no reversal of a posted write-off or offset, so none is built (owner decision needed); (6) every new collection's rep must equal the customer's active rep (database); (7) refused reversals and D1-blocked posts are audited; (8) a field collection posts on its entry date; (9) self-service accounts may read a customer's open invoices (`collection-state`) only for their own customers |
| 17-12-2026 | Owner approved Phase 5 Step 3 (`6a82bc7`) with interpretations 1–4 and 6–9, and decided **R1**: a posted shortage write-off or commission offset is never edited or deleted and is corrected only by a separate compensating reversal document (mandatory reason; `sr:APPROVE` + `accounting:APPROVE`; `posting.journalApprovalThreshold` decides direct vs. approval request; the original poster never reverses directly; requester ≠ approver, O1 preserved; every attempt and outcome audited; original document and posting date preserved, separate accounting entry). Recorded in docs/PHASE5_PLAN.md §1.4c; impact assessment and open implementation points in §18. New Step 3R inserted before Step 4; neither starts before the owner reviews §18 |
| 17-12-2026 | Owner approved docs/PHASE5_PLAN.md §18.3 points 1–5 as proposed (separate reversal table; D8 date; refused while the rep is inactive; the approver who posted the document is its original poster, the requester is not barred; close the raw-reversal gap for Phase 5 documents, Phase 2–3 equivalent a Phase 6 open item) and authorized Step 3R only. `db:verify` check (c) does not re-check permissions at verification time (a later role change would flag correct history); permissions are enforced when the reversal is written |
| 17-12-2026 | Owner approved Step 3R on `bfba9ee`, accepted the `db:verify` check (c) difference, and authorized one follow-up: store the authorization evidence (actor, time, threshold in force, `sr:APPROVE`, `accounting:APPROVE`; the approver's for requests) in each new reversal audit entry, read at action time, no backfill. No `db:verify` check added: entries written before the change have no evidence and must not be backfilled, so a check would need a cut-off date and would add nothing the reversal guard does not already enforce at insert |
| 17-12-2026 | Owner authorized Step 4 (Commission) and approved §19 G1–G9 as recommended: goods value only, payments cover goods first (min(A, N − C)); returns reduce the base only when collected value is taken back; rate in force on each event's date; G4–G9 as proposed; G8 allocation date nullable, legacy rows use the collection's date. Implementation interpretations (reported with the Step 4 review): a negative statement posts the mirror journal and may leave 2300 negative (rep owes; later commission nets it; payments and offsets still need a positive balance); a zero statement posts without a journal; a rep's own rule may not be added over dates a submitted / posted statement already calculated with another rule, and a draft calculated before a rule change is refused at submission until recalculated; the Step 3R `db:verify` test fixture now uses a real posted statement |
| 17-12-2026 | Owner approved Step 4, approved Step 5 decisions T1–T15 and U1–U5 (docs/PHASE5_STEP5_PLAN.md) and authorized Step 5 (Targets) only, with the T13 condition that Step 4 commission results stay unchanged (verified: identical). Implementation interpretations, reported with the Step 5 review: a target refused because its month is frozen is checked again at commit; an edit carries the version it was read at, and a change made meanwhile is refused; the list is not paged (at most 24 months per request) |
| 18-12-2026 | Owner approved Step 5 (Targets) on `48930cb`. Final clarification, explicitly accepted by the owner: customer refunds made through journal vouchers are not included in Commission or Targets calculations; only Sales Return documents are included |
| 19-12-2026 | Owner approved the Step 6 plan decisions (S1–S15, C1–C7, P1–P7, Q1–Q4), correction 4a, and Option A for P2: the exit-date database guard lands in 6b together with the exit-date input, so that no existing deactivation path is broken in 6a; legacy inactive employees without an exit date are kept unchanged. Authorized 6a and 6b only |
| 20-12-2026 | Owner approved the Step 6c plan (docs/PHASE5_STEP6C_PLAN.md) with OD-1–OD-6 as recommended: OD-1 S10b extends to whole-sheet reversal (app + additive migration); OD-2 past submitters and recalculators stay makers; OD-3 no omission of an eligible employee with a structure; OD-4 a net-0 line posts nothing, an all-zero sheet is refused; OD-5 masking stays in 6e (documented limitation of the draft branch); OD-6 informational *check join / exit date* list. Authorized Step 6c only |
| 15-12-2026 | Phase 2: spreadsheet libraries `read-excel-file` (read .xlsx) and `papaparse` (CSV) chosen; `exceljs` and `write-excel-file` rejected because of audit advisories. Templates and reports are CSV, which Excel opens directly |
| 21-12-2026 | Owner approved Step 6c (`727be62`) with its final audit corrections (`12cd6e7`, `e5031fa`, `cf19f59`; docs/PHASE5_STEP6C_PLAN.md §12). The OD-5 deployment restriction stays in force until Step 6e. Step 6d not authorized yet |
| 21-12-2026 | Owner accepted the Step 6d plan's decisions (docs/PHASE5_STEP6D_PLAN.md §10) as recommended: OD-7 the paid employee's login may request (never perform or approve) a payment reversal above the threshold; OD-8 masking stays in 6e and the OD-5 deployment restriction also covers salary payments; OD-9 Pay sheet = one account, date and reference, each line's full unpaid amount, own and fully paid lines skipped, all or nothing; OD-10 6d shows paid / unpaid on screen with an Unpaid list, the unpaid report and CSV come in 6e |
| 21-12-2026 | Owner approved the Step 6d plan and authorized its implementation ("Approve and implement"). Step 6e not authorized |
| 21-12-2026 | Owner approved Step 6d (`2a05c99`, `d3d9ace`, `7e09c95`, `59024c3`) and the additive migration that closes the database-level race between a salary payment and a whole-sheet reversal ("Approve 6d and migration"). The OD-5 deployment restriction stays in force until Step 6e. Step 6e not authorized |
| 22-12-2026 | Owner approved the Step 6d database race fix (`5c965f8`, migration `20261221000100_phase5_salary_payment_sheet_lock`; "Approve migration fix"). Step 6d is complete. The OD-5 deployment restriction stays in force until Step 6e. Step 6e not authorized |
| 22-12-2026 | Owner accepted the Step 6e plan's decisions (docs/PHASE5_STEP6E_PLAN.md §10) as recommended: OD-11 Cash Flow shows salary payments and their reversals as operating "Salaries paid"; OD-12 payslips only for lines of posted sheets with net > 0; OD-13 the audit viewer also hides the record id of salary entries from users without `salary:VIEW`; OD-14 the OD-5 deployment restriction stays until Step 6f is approved, and a Salary menu item under Staff is added (hidden while `DELIVERED_PHASE` is 4). Implementation not yet authorized |
| 22-12-2026 | Owner approved the Step 6e plan and authorized implementation ("Approve and implement"). Implemented the same day (row *6e*); stopped for owner review (S15). Step 6f not authorized |
| 22-12-2026 | Owner approved Step 6e (`b42dc62`, `784cf9e`; "Approve Step 6e"; CI on `784cf9e`: both jobs succeeded). The OD-5 deployment restriction stays in force until Step 6f is approved (OD-14). Step 6f not authorized |
| 22-12-2026 | Step 6f plan written at the owner's request (docs/PHASE5_STEP6F_PLAN.md): E2E, endpoint walk, full regression, clean install and upgrade checks, security scan, `npm audit`, Step 6 docs. New finding: `npm audit` reports GHSA-f763-mv98-7rv9 (`mysql2` via the Prisma CLI, dev-only) — OD-15; PR #4 body edit — OD-16. Implementation not yet authorized |
| 22-12-2026 | Owner accepted the Step 6f plan's decisions (docs/PHASE5_STEP6F_PLAN.md §9) as recommended — OD-15 `overrides.mysql2 = 3.27.0` with the Prisma CLI check; OD-16 update only the Step 6 row of the PR #4 description — and authorized implementation ("Accept and implement"). Implemented the same day (row *6f*); stopped for owner review (S15). The OD-5 deployment restriction stays in force until Step 6f is approved. Step 7 not authorized |
| 22-12-2026 | Owner approved Step 6f (`214ca19`; "Approve 6f and OD-17a"; CI on `214ca19`: both jobs succeeded). Step 6 is complete. The OD-5 deployment restriction is lifted (OD-14); menus stay hidden until Step 9, PR #4 stays Draft, production deployment is not authorized. Owner chose OD-17 (a): trust `X-Forwarded-For` only from a configured reverse proxy. **Paused before any code change:** option (a) said that without the setting the socket address is used, but under `next start` a route handler never sees the socket address, and Next.js 16.5.1 keeps a client-sent `X-Forwarded-For` unchanged (it fills the header only when it is missing). Option (a) cannot be built exactly as approved; a corrected option was put to the owner. Step 7 not authorized |
| 22-12-2026 | Owner approved OD-17 (a′) ("Approve OD-17 a prime"): `TRUSTED_PROXY_HOPS` (default 1), client address from the right of `X-Forwarded-For`, README proxy configuration, direct exposure not supported. Implemented the same day (*Step 6 security notes*, row *Client address*); no migration, no other behaviour change. Stopped for owner review. Step 7 not authorized |
| 22-12-2026 | Owner approved the OD-17 (a′) implementation (`eb26e95`; "Approve OD-17 fix"; CI on `eb26e95`: both jobs succeeded). Step 6 and OD-17 are complete. Step 7 not authorized |
| 22-12-2026 | Owner confirmed that Steps 6a and 6b (`5acb43f`) are approved; their rows said "Awaiting owner review" because no approval had been recorded. Owner asked for the Step 7 plan (docs only; implementation not authorized) |
| 22-12-2026 | Step 7 plan written (docs/PHASE5_STEP7_PLAN.md): messaging M6 in sub-steps 7a–7c; one additive migration pair; owner decisions OD-18 (`nodemailer` 10.6.10) – OD-24. Implementation not yet authorized |
| 22-12-2026 | Owner accepted OD-18 – OD-24 as recommended and authorized Step 7 ("Accept and implement"). Step 7a implemented the same day (row *7a*); stopped for owner review. 7b not started |
| 22-12-2026 | Owner approved Step 7a (`23fcc86`, docs `bcb3742`; "Approve 7a"; CI on `bcb3742`: both jobs succeeded), with the technical choices of docs/PHASE5_STEP7_PLAN.md §13, in answer to "approve 7a and start 7b?". Step 7b started |
| 22-12-2026 | Step 7b implemented (row *7b*; docs/PHASE5_STEP7_PLAN.md §14, with nine interpretations reported for review); stopped for owner review. 7c not started |
| 22-12-2026 | Owner approved Step 7b (`e53d351`, docs `d11010b`; "Approve 7b, start 7c"; CI on `d11010b`: both jobs succeeded), with the interpretations of docs/PHASE5_STEP7_PLAN.md §14. Step 7c implemented the same day (row *7c*); stopped for owner review. Step 8 not started |
| 22-12-2026 | Owner approved Step 7c (`853534c`, docs `4e48aff`; "Approve 7c, plan Step 8"; CI succeeded) with the interpretations of docs/PHASE5_STEP7_PLAN.md §15; Step 7 is complete. Step 8 library audit and plan written (docs/PHASE5_STEP8_PLAN.md, OD-25 – OD-30 open); no code |
| 22-12-2026 | Owner accepted OD-25 – OD-30 as recommended ("Accept OD, start 8a"): `write-excel-file` + `pdfkit`; Hind Siliguri; a return counts on its own date; area = the customer's area today; 24 months, 10,000 rows for CSV / XLSX, 2,000 for PDF / print, refused above; slow stock = no sale in the last N days, default 90. Step 8a implemented the same day (row *8a*); stopped for owner review. 8b not started |
| 22-12-2026 | Owner approved Step 8a and authorized 8b ("Approve 8a, start 8b"). Step 8b implemented the same day (row *8b*); stopped for owner review. 8c not started |
| 22-12-2026 | Owner approved Step 8b and authorized 8c ("Approve 8b, start 8c"). Step 8c implemented the same day (row *8c*); stopped for owner review. 8d not started |
| 22-12-2026 | Owner approved Step 8c and authorized 8d ("Approve 8c, start 8d"). Step 8d implemented the same day (row *8d*); OD-31 (indexes) open; stopped for owner review. Step 9 not started |
| 22-12-2026 | Owner approved Step 8d and OD-31 (a) ("Approve 8d and OD-31"): one forward-only migration that only adds six indexes. Implemented the same day (row *OD-31*); stopped for owner review. Step 9 not authorized |
| 22-12-2026 | Owner approved OD-31 and asked for the Step 9 plan ("Approve, plan Step 9"). Step 8 is complete. Plan written (docs/PHASE5_STEP9_PLAN.md) with OD-32 – OD-34 for the owner; no code until they are accepted |
| 22-12-2026 | Owner accepted OD-32 – OD-34 and authorized Step 9a ("Accept OD, start 9a"). Implemented the same day (row *9a*); OD-35 raised; stopped for owner review. Step 9b not started |
| 22-12-2026 | Owner approved Step 9a, OD-35 (a) and the start of 9b ("Approve 9a, OD-35, 9b"). Both implemented the same day (row *9b, OD-35*); stopped for owner review. Step 10 not started; showing the menus does not authorize production deployment |
| 22-12-2026 | Owner approved Step 9b and OD-35 as implemented; Step 9 is complete ("Approve 9b, plan Step 10"). Step 10 plan written: upgrade test from Phase 4, regression, security scan. OD-36 (no reversal of a commission payment, G7) and OD-37 (delivery in parts) put to the owner. No code |
| 22-12-2026 | Owner accepted OD-36 (a): reversal of a commission payment is built before the final verification; and OD-37 (a): verification in two parts ("Accept OD, design 10a"). Design written; OD-38 (may the recorder decide a request) and OD-39 (inactive SR / DSR) put to the owner. No code |
| 22-12-2026 | Owner approved the Step 10a design with its two migrations, OD-38 (a): the recorder of a commission payment never decides its reversal; OD-39 (a): refused while the SR / DSR is inactive ("Accept OD, build 10a"). Implemented; awaiting review |
| 22-12-2026 | Owner approved Step 10a and the start of 10b ("Approve 10a, start 10b"). 10b done |
| 22-12-2026 | Owner approved Step 10b and the start of 10c ("Approve 10b, start 10c"). 10c done; awaiting review. OD-40 (a name can be added to a salary sheet's editors by direct SQL) put to the owner; nothing changed |
| 23-12-2026 | Owner approved Step 10c and OD-40 (a) ("Approve 10c, fix OD-40"): one migration that lets only the application record a salary sheet's editors. Done |
| 23-12-2026 | Owner approved OD-40 and marking PR #4 ready for review ("Approve, mark PR ready"). Merge, production deployment and Phase 6 are not authorized |
| 23-12-2026 | Owner approved the merge of PR #4 ("Merge PR 4"): merge commit `fad05b8`; both CI jobs passed on `main`. No deployment |
| 23-12-2026 | Phase 6 plan written at the owner's request ("Plan Phase 6"): docs/PHASE6_PLAN.md, decisions OD-41 – OD-49. No code |
| 23-12-2026 | Owner accepted OD-41 – OD-49 as recommended and authorized Phase 6 Step 1 ("Accept OD, start Step 1"). Built: two database roles, fixed search path (migration `20261223000000`); awaiting review |
| 23-12-2026 | Owner approved Phase 6 Step 1 and authorized Step 2 ("Approve, start Step 2"). Built: migration `20261224000000_phase6_linked_reversals`; awaiting review, with OD-50 (lines of a reversal) |
| 23-12-2026 | Owner approved Phase 6 Step 2 and accepted OD-50 (a) ("Approve, start Step 2a"). Built: migration `20261225000000_phase6_mirror_reversals` |
| 23-12-2026 | Owner approved Phase 6 Step 2a and authorized Step 3 ("Approve, start Step 3"). Built: Content-Security-Policy, HSTS (one day to begin with), Next.js 16.5.3; no migration; awaiting review |
| 23-12-2026 | Owner approved Phase 6 Step 3 and authorized Step 4 ("Approve, start Step 4"). Built: attachments and their backup; interpretations in docs/PHASE6_PLAN.md §17; awaiting review |
| 23-12-2026 | Owner approved Phase 6 Step 4 and authorized Step 5 ("Approve, start Step 5"). Targets of OD-47 measured and met; no index needed; awaiting review |
| 23-12-2026 | Owner approved Phase 6 Step 5 and authorized Step 6 ("Approve, start Step 6"). Built and rehearsed on empty machines; no production system touched; interpretations in docs/PHASE6_PLAN.md §19; awaiting review |
| 23-12-2026 | Owner approved Phase 6 Step 6 and authorized Step 7 ("Approve, start Step 7"). Upgrade test, regression and security scan done; one High defect found and fixed (docs/PHASE6_PLAN.md §20); awaiting review. Marking PR #5 ready, merge and production deployment are not authorized |
| 23-12-2026 | Owner approved Phase 6 Step 7 and marking PR #5 ready for review ("Approve, mark PR ready"). Merge and production deployment are not authorized |
| 23-12-2026 | Owner approved the merge of PR #5 ("Merge PR 5"): `8f6b098` on `main` |
| 23-12-2026 | Owner chose Ubuntu 24.04 and Google Drive for the backup copies; the secret backup key stays away from the server ("Key বাইরে, plan লিখুন"). docs/PRODUCTION_PLAN.md written with OD-51 – OD-54; no server touched, no code changed |
| 23-12-2026 | Owner accepted OD-51 – OD-54 as recommended and approved the plan ("Accept OD, approve plan"). The start of real work needs the owner's written "go" |

## Known environment notes
- `prisma migrate dev` names a new migration from the clock. Until 18-12-2026 that sorts before the existing Phase 2 migrations; rename the folder as the *Migration naming rule* says (CI refuses it otherwise).
- Prisma refuses `migrate reset` when run by an AI agent. Reset the dev database manually: `DROP SCHEMA public CASCADE; CREATE SCHEMA public;`, then `npx prisma migrate deploy && npm run db:seed`.
- Playwright: if its bundled browser is missing, set `PW_CHROMIUM_PATH` to an installed Chromium.
- Running the checks locally: `npx tsc --noEmit`, `npm run lint`, `npx vitest run` (needs `TEST_DATABASE_URL`; the database name must contain "test"), `npm run build` then `npm run test:e2e` (rebuilds the `dms_e2e` database; set `PW_CHROMIUM_PATH` if needed), `npm run db:check-migrations`, `npm run db:verify`.
- Test helpers wipe a test database by switching off the `dms_no_truncate` trigger for that one statement. Never do this on a real database. The wipe also copies the six `message_templates` rows (created by migration `20261222000200`, which its truncation would otherwise lose through the foreign key to `users`) and puts them back without their editor.
- Upgrading a real database: back up, `npx prisma migrate deploy`, `npm run db:seed`, `npm run db:verify`; on a failed migration restore with `scripts/restore.sh` (docs/DATABASE.md §11).
