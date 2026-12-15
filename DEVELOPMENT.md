# DEVELOPMENT.md — Progress Log

Project: Distribution Management System (wholesale + retail, Bangladesh, BDT)

## Current status
**Stage:** Phase 2 (Products, Inventory & Purchasing) — ✅ complete (15-12-2026). **Waiting for review and approval to start Phase 3.**

## Phases
| Phase | Scope | Status |
|---|---|---|
| 0 | Design documents | ✅ Approved 15-12-2026 |
| 1 | Foundation: setup, DB, auth, RBAC, layout, settings, tests | ✅ Complete (pushed, commit 74a19b5) |
| 2 | Products & Inventory, Purchase (landed cost), imports | ✅ Complete — awaiting review |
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
- **Negative stock is refused** (`INSUFFICIENT_STOCK`, with available and required quantities). The engine has an `allowNegative` flag for the Phase 3 approval flow; in Phase 2 it is only on when an Admin enables `stock.allowNegative`.
- Whole-number units reject fractional quantities everywhere.
- Back-dating: a stock document dated before a product's latest movement needs an Admin's approval (decision 7). The approval is tied to the exact date.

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
- **Landed cost:** the invoice discount is shared by value; extra costs are shared by value or quantity (setting). A cost is either billed by the supplier (added to the payable) or paid directly from a money account. The last line takes the rounding remainder.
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
  - A back-dated adjustment needs an Admin approver. Editing a submitted draft withdraws the request.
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

## Fixes found during Phase 1 verification
- Backup list crashed once a backup existed (Node 22 `fs.Stats` dates are getters and are lost when spread). Fixed; covered by `tests/integration/backup.test.ts` and the E2E backup test.
- Dialogs had no accessible name, and the navigation landmark label sat on the wrong element. Both fixed.
- Build-tracing warnings for runtime-configured upload and backup folders. Fixed.

## Carried over to later phases
- Cash / bank overdraw guard on payments: Phase 4, when money-account opening balances and vouchers exist. Until then a supplier payment can take a cash account below zero.
- Negative-stock override with approval (the engine flag exists): Phase 3, with sales.
- Physical stock count sheets (count → variance → adjustment): Phase 3, when stock moves daily through sales. Count differences can already be posted as "Physical count" adjustments.
- Low-stock notifications: Phase 3, with sales. Low stock is already shown on the Products and Stock screens.
- Customer screens: Phase 3. Customers and their opening balances can already be imported and are stored.
- Native date pickers show the browser's own format (for example mm/dd/yyyy on an English-US browser); every date the app displays is DD-MM-YYYY. A custom DD-MM-YYYY picker is planned for Phase 6 polish.
- Approval screens for credit override (Phase 3) and reversals and journal vouchers (Phase 4).
- A Sales Representative's dashboard limited to their own customers: Phase 5, when SR/DSR records exist.
- Content-Security-Policy with nonces and HSTS: Phase 6 (HSTS belongs on the HTTPS reverse proxy).
- Dark mode: not planned unless requested.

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
| 15-12-2026 | Phase 2: spreadsheet libraries `read-excel-file` (read .xlsx) and `papaparse` (CSV) chosen; `exceljs` and `write-excel-file` rejected because of audit advisories. Templates and reports are CSV, which Excel opens directly |

## Known environment notes
- Prisma refuses `migrate reset` when run by an AI agent. Reset the dev database manually: `DROP SCHEMA public CASCADE; CREATE SCHEMA public;`, then `npx prisma migrate deploy && npm run db:seed`.
- Playwright: if its bundled browser is missing, set `PW_CHROMIUM_PATH` to an installed Chromium.
