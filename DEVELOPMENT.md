# DEVELOPMENT.md — Progress Log

Project: Distribution Management System (wholesale + retail, Bangladesh, BDT)

## Current status
**Stage:** Phase 1 (Foundation) — ✅ complete (15-12-2026). **Waiting for approval to start Phase 2.**

## Phases
| Phase | Scope | Status |
|---|---|---|
| 0 | Design documents | ✅ Approved 15-12-2026 |
| 1 | Foundation: setup, DB, auth, RBAC, layout, settings, tests | ✅ Complete — awaiting review |
| 2 | Products & Inventory, Purchase (landed cost), imports for these | Pending approval |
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

## Test results (15-12-2026)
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

## Fixes found during Phase 1 verification
- Backup list crashed once a backup existed (Node 22 `fs.Stats` dates are getters and are lost when spread). Fixed; covered by `tests/integration/backup.test.ts` and the E2E backup test.
- Dialogs had no accessible name, and the navigation landmark label sat on the wrong element. Both fixed.
- Build-tracing warnings for runtime-configured upload and backup folders. Fixed.

## Carried over to later phases (not Phase 1 scope)
- Import screens (Excel/CSV with preview and error report): each in its own module's phase. The `import_jobs` table is ready.
- Approval workflow screens: Phase 2 (back-dated stock), Phase 3 (credit override), Phase 4 (reversals). The `approval_requests` table is ready.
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

## Known environment notes
- Prisma refuses `migrate reset` when run by an AI agent. Reset the dev database manually: `DROP SCHEMA public CASCADE; CREATE SCHEMA public;`, then `npx prisma migrate deploy && npm run db:seed`.
- Playwright: if its bundled browser is missing, set `PW_CHROMIUM_PATH` to an installed Chromium.
