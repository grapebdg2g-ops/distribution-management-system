# DMS — System Architecture

> Deliverables 1 (architecture), 2 (folder structure), 8 (security) and module communication.
> Database: [DATABASE.md](DATABASE.md) · Workflows: [WORKFLOWS.md](WORKFLOWS.md) · Plan & risks: [PHASE1_PLAN.md](PHASE1_PLAN.md)

## 1. Architectural style

**Modular monolith** in a single Next.js application, backed by one PostgreSQL database.

Why not microservices: one business, one warehouse, one database, and financial postings that must be
atomic across inventory + accounting + party ledgers. A monolith gives us a single ACID transaction for
"post a sale" — the most important correctness property of the system. Module boundaries are enforced in
code (folders + import rules), so a module can be extracted later if it ever needs to be.

```
┌──────────────────────────────── Browser ────────────────────────────────┐
│  Next.js App Router pages (React 19, Tailwind, Recharts, TanStack Query)│
└───────────────▲──────────────────────────────────────────┬──────────────┘
                │ HTML / RSC                               │ fetch JSON  (REST /api/v1/*)
┌───────────────┴──────────────────────────────────────────▼──────────────┐
│                       Next.js server (Node.js 22 LTS)                   │
│  proxy.ts ─────── session cookie presence check → redirect to /login    │
│                                                                         │
│  API route handlers  (thin: parse → authorize → call service → JSON)    │
│        │                                                                │
│        ▼                                                                │
│  ┌───────────── Domain services (src/server/modules/*) ──────────────┐  │
│  │ products  inventory  purchases  sales  customers  suppliers       │  │
│  │ accounting  expenses  sr  reports  comms  users  settings         │  │
│  └──────────────┬────────────────────────────────────────────────────┘  │
│                 ▼                                                       │
│  ┌──────────── Posting Engine (src/server/posting) ─────────────────┐   │
│  │  postJournal()   applyStockMovements()   nextDocNumber()         │   │
│  │  — the ONLY code allowed to write journal lines / stock / numbers│   │
│  └──────────────┬───────────────────────────────────────────────────┘   │
│                 ▼                                                       │
│     Prisma Client 7 (+ @prisma/adapter-pg)   ·   audit logger           │
└─────────────────┬───────────────────────────────────────────────────────┘
                  ▼
        PostgreSQL 16/17  (constraints, triggers, partial indexes)
                  │
   Side channels: SMS gateway · SMTP · file storage (logos/attachments) · pg_dump backups
```

### Layers and rules

| Layer | Location | Responsibility | May call |
|---|---|---|---|
| UI | `src/app/(dashboard)/**`, `src/components` | Pages, forms, tables, charts | REST API only (never Prisma) |
| API | `src/app/api/v1/**/route.ts` | Zod validation, `requirePermission()`, idempotency, HTTP mapping | Services |
| Service | `src/server/modules/<module>/service.ts` | Business rules (credit limit, pricing, stock policy) | Posting engine, other modules' **public** functions, Prisma (own tables) |
| Posting engine | `src/server/posting` | Balanced journals, WAC stock movements, document numbers, FY lock | Prisma inside the caller's transaction |
| Data | Prisma + SQL migrations | Integrity constraints that must hold even if code has a bug | — |

**Defence in depth for money:** a rule is enforced in the service (friendly error), in the posting engine
(invariant assertion), and where possible in the database (CHECK / trigger), so a bug in one layer cannot
silently corrupt the books.

## 2. Technology stack (versions checked against npm on 15-12-2026)

| Concern | Choice | Version to pin | Note |
|---|---|---|---|
| Runtime | Node.js | 22 LTS | |
| Framework | Next.js (App Router) | 16.5.x | Route handlers for REST |
| UI | React | 19.x | |
| Language | TypeScript | 5.9.x | TS 7 (native) is out but very new; adopt after tooling settles |
| Styling | Tailwind CSS | 4.3.x | Purple/white design tokens in CSS variables |
| Icons | lucide-react | latest 1.x | |
| Charts | Recharts | 3.x | |
| Data fetching | TanStack Query | 5.x | caching, optimistic UI for lists |
| Tables | TanStack Table | 8.x | server-side sort/filter/paginate |
| Forms / validation | react-hook-form + Zod | Zod 4.x | **same Zod schemas on client and server** |
| ORM | Prisma | **7.10.x** (8.0 is still RC) | `prisma.config.ts`, driver adapter `@prisma/adapter-pg` |
| Database | PostgreSQL | 16 or 17 | |
| Money math | decimal.js (Prisma `Decimal`) | 10.x | no JS `number` for money, ever |
| Password hashing | argon2 (argon2id) | 0.4x | |
| Excel / CSV | write-excel-file / own CSV writer | 4.1.21 | Phase 5 Step 8 audit (docs/PHASE5_STEP8_PLAN.md §2); at most 10,000 rows |
| PDF | pdfkit with Hind Siliguri (OFL) | 0.21.0 | server-side, Bangla conjuncts; at most 2,000 rows |
| Email | nodemailer (SMTP) | — | creds from env |
| SMS | provider adapter (e.g. SSL Wireless, BulkSMSBD, Twilio) | — | chosen per your account |
| Tests | Vitest (unit/integration on real Postgres), Playwright (E2E) | 5.x / 1.66 | |
| Dates | date-fns + date-fns-tz | — | store `DATE` for business dates, display DD-MM-YYYY, Asia/Dhaka |

Exact versions are locked in `package.json` + lockfile during Phase 1 setup and recorded in DEVELOPMENT.md.

## 3. Project folder structure

```
qldms/
├─ DEVELOPMENT.md                 progress log, completed / pending features
├─ README.md                      install & configuration
├─ .env.example                   every variable documented, no secrets
├─ prisma.config.ts
├─ prisma/
│  ├─ schema.prisma
│  ├─ migrations/                 generated + hand-written SQL (constraints/triggers)
│  └─ seed/                       roles, permissions, chart of accounts, settings,
│                                 default warehouse, walk-in customer, super-admin
├─ docs/                          these design documents
├─ scripts/                       backup.sh, restore.sh, restore-drill.sh, verify-ledgers.ts
├─ public/
├─ src/
│  ├─ app/
│  │  ├─ (auth)/login/page.tsx
│  │  ├─ (dashboard)/
│  │  │  ├─ layout.tsx            sidebar + topbar shell
│  │  │  ├─ page.tsx              dashboard
│  │  │  ├─ products/ …           list, new, [id], categories, brands, units
│  │  │  ├─ purchases/ …          (sidebar: Products Receive)
│  │  │  ├─ orders/ …
│  │  │  ├─ sales/ …              new (wholesale|retail), [id], returns
│  │  │  ├─ stock/ …              current, movements, adjustments, counts
│  │  │  ├─ suppliers/ …
│  │  │  ├─ sr/ …
│  │  │  ├─ customers/ …          (sidebar: Retailer)
│  │  │  ├─ accounting/ …         (sidebar: Transaction) vouchers, ledgers, statements
│  │  │  ├─ staff/ …
│  │  │  ├─ reports/ …
│  │  │  ├─ messaging/ …          (sidebar: SMS & Email)
│  │  │  ├─ users/ …              (sidebar: User Account)
│  │  │  └─ settings/ …
│  │  ├─ print/[doc]/[id]/        print-optimised pages (A4 / thermal)
│  │  └─ api/v1/
│  │     ├─ auth/{login,logout,me}/route.ts
│  │     ├─ products/route.ts, products/[id]/route.ts …
│  │     └─ (one folder per module, mirrors src/server/modules)
│  ├─ components/
│  │  ├─ ui/                      Button, Input, Select, Dialog, Badge, Card, Tabs…
│  │  ├─ data-table/              DataTable, filters, pagination, export menu
│  │  ├─ forms/                   MoneyInput, QtyInput, DateInput (DD-MM-YYYY), ProductPicker
│  │  ├─ layout/                  Sidebar, Topbar, Breadcrumbs, PermissionGate
│  │  └─ charts/
│  ├─ lib/                        client+server safe helpers
│  │  ├─ money.ts                 Decimal helpers, BDT formatter (৳ 1,23,456.00 vs 123,456.00*)
│  │  ├─ dates.ts                 Asia/Dhaka, DD-MM-YYYY
│  │  ├─ validation/              shared Zod schemas per module
│  │  └─ permissions.ts           permission constants (module × action)
│  ├─ server/                     server-only (import 'server-only')
│  │  ├─ db.ts                    Prisma client singleton
│  │  ├─ auth/                    session, password, rate-limit, csrf
│  │  ├─ http/                    handler wrapper: errors, auth, idempotency, audit
│  │  ├─ posting/                 journal.ts, stock.ts, numbering.ts, period-lock.ts
│  │  ├─ modules/<module>/        service.ts, queries.ts, types.ts
│  │  ├─ reports/                 SQL-backed report queries
│  │  ├─ export/                  pdf/, excel.ts, csv.ts
│  │  └─ comms/                   sms/ (provider adapters), email.ts, templates.ts
│  ├─ generated/prisma/           Prisma client output (git-ignored)
│  └─ proxy.ts                    (Next 16 name for middleware)
└─ tests/
   ├─ unit/                       money, WAC math, pricing
   ├─ integration/                posting engine on a real test DB
   └─ e2e/                        Playwright flows
```
\* Number format: the spec says "standard English number format", so default is `123,456.00`. Lakh/crore grouping can be a setting.

## 4. How modules communicate

All modules share **one database and one transaction scope**; they do **not** call each other over HTTP.
Communication is by direct, typed function calls into another module's public service API, and every
financially relevant effect goes through the Posting Engine.

```
            ┌───────────┐      prices, units      ┌───────────┐
            │ Products  │◄────────────────────────│  Sales    │
            └─────┬─────┘                          └──┬──┬──┬──┘
       stock state│                    credit check   │  │  │ commission accrual
            ┌─────▼─────┐   stock movements (WAC)     │  │  └────────────► SR & DSR
            │ Inventory │◄────────────────────────────┘  │
            └─────▲─────┘                                │ journal (AR, Sales, VAT, COGS, Inv)
                  │ stock in                             ▼
            ┌─────┴─────┐  journal (Inv, AP)      ┌──────────────┐
            │ Purchases │────────────────────────►│  Accounting  │◄── Expenses / Income / Vouchers
            └─────┬─────┘                         │ (GL + sub-   │
                  │ payable                       │  ledgers)    │──► Reports / Dashboard (read-only)
            ┌─────▼─────┐                         └──────▲───────┘
            │ Suppliers │──── ledger = AP lines ─────────┘
            └───────────┘     Customers ledger = AR lines ┘
  Events after commit ──► Comms (SMS/email queue) · Notifications (low stock, approvals)
```

Concrete contract — posting a sale (`salesService.post(saleId, user)`):

```ts
await prisma.$transaction(async (tx) => {
  const sale = await lockDraftSale(tx, saleId);                 // SELECT … FOR UPDATE
  assertPeriodOpen(tx, sale.date);                              // FY not closed
  await customers.assertCreditAvailable(tx, sale, user);        // credit limit or approved override
  const costed = await inventory.applyMovements(tx, {           // locks inventory rows, checks stock,
    source: 'SALE', sourceId: sale.id, lines: sale.items.map(out) // writes stock_movements, returns WAC
  });
  const je = await posting.postJournal(tx, buildSaleJournal(sale, costed)); // asserts Dr = Cr
  await finalizeSale(tx, sale, costed, je);                     // number, status POSTED, costTotal
  await audit(tx, user, 'POST', 'Sale', sale.id);
}, { isolationLevel: 'ReadCommitted', timeout: 15000 });
afterCommit(() => comms.enqueue('INVOICE_CREATED', saleId));    // never inside the money tx
```

Rules:
1. Only `src/server/posting` writes `journal_entries`, `journal_entry_lines`, `stock_movements`, `inventory`, `document_sequences` (enforced by an ESLint `no-restricted-imports` rule + code review + DB triggers on immutability).
2. Reports and dashboard are **read-only** SQL over ledgers — they never maintain their own totals.
3. Side effects (SMS, email, notifications) run **after commit** from a `message_log` queue, so a failed SMS can never roll back or duplicate a sale.

## 5. API design

- REST, versioned: `/api/v1/<resource>`; JSON; Decimal values serialised as **strings** (`"1250.50"`).
- Standard verbs: `GET list` (`?page&pageSize&sort&search&from&to`), `GET :id`, `POST`, `PATCH` (drafts only), and **action endpoints** for state changes: `POST /sales/:id/post`, `POST /sales/:id/reverse`, `POST /stock-adjustments/:id/approve`.
- No `DELETE` for posted documents (returns 409). Drafts may be deleted with `delete` permission.
- Error envelope: `{ error: { code: 'INSUFFICIENT_STOCK', message, details } }`.
- `Idempotency-Key` header **required** on every money-moving POST (payments, collections, post actions).
- Exports: `GET /reports/<name>?format=pdf|xlsx|csv` streams a file using the same query as the screen.

## 6. Security architecture (Deliverable 8)

| Threat / requirement | Control |
|---|---|
| Authentication | Username/email + password. **argon2id** hashes (memory-hard). Server-side sessions: random 256-bit token in an `HttpOnly; Secure; SameSite=Lax` cookie, only its SHA-256 stored in `sessions`. Idle timeout (e.g. 30 min) + absolute timeout (12 h). Revocable (logout-all, admin force-logout). |
| Brute force | Rate limit login per IP and per username (sliding window, Postgres-backed so it survives restarts and works on 1 instance; Redis optional later). Account lock after N failures, `login_history` for every attempt. |
| Authorization (RBAC) | Permission = `module × action` (VIEW, CREATE, EDIT, POST, APPROVE, DELETE, EXPORT, PRINT). Roles hold permissions; seeded 7 default roles, editable by Super Admin. **Every route handler** calls `requirePermission(module, action)`; the UI hides what you can't do but the server is authoritative. Super Admin role cannot be removed from the last super admin. |
| Segregation of duties | Maker-checker on stock adjustments, credit-limit overrides, reversals and journal vouchers above a configurable amount: approver ≠ creator. |
| Data scoping | Sales Representatives see only their assigned customers / own sales (row-level filter in queries). |
| CSRF | SameSite=Lax cookie + check `Origin`/`Host` on all state-changing requests + double-submit CSRF token header for non-GET. |
| Input validation | Zod on every request body/query; Prisma parameterised queries; raw SQL only through tagged templates. File uploads: type allow-list, size limit, random file names, stored outside `public/`, served via authorised route. |
| XSS / headers | React escaping; Content-Security-Policy with a new nonce per page answer and HSTS (`src/proxy.ts`, `src/server/http/security-headers.ts`); `X-Frame-Options: DENY`, `Referrer-Policy` and others in `next.config.ts`. Message templates rendered with escaping. |
| Financial integrity | DB transactions; `SELECT … FOR UPDATE` on inventory & sequences; idempotency keys; immutability triggers on posted ledgers; balanced-entry trigger; closed-FY lock. |
| Audit | `audit_logs` for create/update/post/reverse/approve/settings/permission changes with before/after JSON, user, IP, request id. Audit table is insert-only (trigger). |
| Secrets | `.env` only (`DATABASE_URL`, `SESSION_SECRET`, `SMS_*`, `SMTP_*`). `.env.example` committed without values. Never logged. |
| Backups | Nightly archive of the database (`pg_dump -Fc`) and the uploaded files, with checksums, encrypted with a public key; 14 on the server, copies kept 12 months away from it (OD-49); a restore compares key figures; restore rehearsed every three months (`scripts/restore-drill.sh`). RPO 24 h (docs/DEPLOYMENT.md). |
| Transport | HTTPS only (reverse proxy: Nginx/Caddy) in production. |
