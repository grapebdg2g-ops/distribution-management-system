# DEVELOPMENT.md — Progress Log

Project: Distribution Management System (wholesale + retail, Bangladesh, BDT)

## Current status
**Stage:** Phase 2 merged into `main` (merge commit `babd16f`, 15-12-2026). **Phase 3 (Sales, Customers & Orders) in progress** on branch `phase-3` under the approved plan docs/PHASE3_PLAN.md (decisions Q1–Q10). Delivered through a draft pull request; not to be merged without the owner's approval. Phase 4 not started.

## Phases
| Phase | Scope | Status |
|---|---|---|
| 0 | Design documents | ✅ Approved 15-12-2026 |
| 1 | Foundation: setup, DB, auth, RBAC, layout, settings, tests | ✅ Complete (pushed, commit 74a19b5) |
| 2 | Products & Inventory, Purchase (landed cost), imports | ✅ Complete — final review (draft PR, branch `phase-2`) |
| 3 | Sales & Customers (wholesale/retail, delivery, returns, collections) | Pending |
| 4 | Accounting (vouchers, expenses/income, statements, opening balances) | Pending |
| 5 | Business operations (SR/DSR, commission, SMS/email, reports) | Pending |
| 6 | Hardening, performance, deployment | Pending |

## Phase 1 — delivered

### Project & database
- Next.js 16.5.1 (App Router), React 19.3, TypeScript 5.9 (strict), Tailwind 4.3, Lucide, Recharts 3.11. Dependency versions are pinned exactly.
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
- `scripts/verify-ledgers.ts` (`npm run db:verify`): 8 ledger integrity checks.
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
1. Name every new migration `<YYYYMMDDHHMMSS>_<snake_case_description>`, with a timestamp **later than the latest existing migration**, currently `20261217000400`. Example: `20261218000000_sales_invoices`. After that, each new one must be later than the previous one.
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
- More cash accounts (petty cash etc.), editing money-account details and transfers between accounts: Phase 4 (account management and contra vouchers). Opening balances of cash, bank and mobile-banking accounts can already be imported.
- Correcting a posted opening balance (by reversal): Phase 4, with journal vouchers. Until then the approval step is the safeguard.
- Sales (Phase 3) must also refuse to sell more than is in stock: the engine and the database already refuse negative stock.
- Physical stock count sheets (count → variance → adjustment): Phase 3, when stock moves daily through sales. Count differences can already be posted as "Physical count" adjustments.
- Low-stock notifications: Phase 3, with sales. Low stock is already shown on the Products and Stock screens.
- Customer screens: Phase 3. Customers and their opening balances can already be imported and are stored.
- Approval screens for credit override (Phase 3) and reversals and journal vouchers (Phase 4).
- A Sales Representative's dashboard limited to their own customers: Phase 5, when SR/DSR records exist.
- Content-Security-Policy with nonces and HSTS: Phase 6 (HSTS belongs on the HTTPS reverse proxy).
- Dark mode: not planned unless requested.
- Back-dated stock documents are refused (Option A). Exact restating of old costs (Option B) is not planned unless needed. Closed-period protection comes with period locking in Phase 4.
- Movements posted before 15-12-2026 may already be out of date order (back-dated with the old Admin approval); the rule applies to new documents.
- Purchases posted before 15-12-2026 (second review) have no recorded landed-cost basis; they show "not recorded".
- Phase 4: the voucher screens must not offer the Inventory account (already refused by the engine and the database), plus the other controls in WORKFLOWS §2.6.
- The E2E suite must run as a whole (Phase 2 tests use users and passwords created by Phase 1 tests).

## Phase 3 — in progress (started 15-12-2026)
Scope and decisions: docs/PHASE3_PLAN.md. Progress is recorded here step by step.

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
| 15-12-2026 | Migration names are fixed history: never renamed or edited; every new migration must sort after the latest one (currently `20261217000400`), enforced by a CI step |
| 15-12-2026 | Second review: Inventory protected in two layers (engine allowlist + commit-time DB rule), not only detected by db:verify |
| 15-12-2026 | Second review: purchases.costAllocation not back-filled for older purchases; recording a guessed basis would falsify the audit trail |
| 15-12-2026 | Phase 2: spreadsheet libraries `read-excel-file` (read .xlsx) and `papaparse` (CSV) chosen; `exceljs` and `write-excel-file` rejected because of audit advisories. Templates and reports are CSV, which Excel opens directly |

## Known environment notes
- `prisma migrate dev` names a new migration from the clock. Until 18-12-2026 that sorts before the existing Phase 2 migrations; rename the folder as the *Migration naming rule* says (CI refuses it otherwise).
- Prisma refuses `migrate reset` when run by an AI agent. Reset the dev database manually: `DROP SCHEMA public CASCADE; CREATE SCHEMA public;`, then `npx prisma migrate deploy && npm run db:seed`.
- Playwright: if its bundled browser is missing, set `PW_CHROMIUM_PATH` to an installed Chromium.
