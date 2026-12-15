# DMS — Phase 1 Plan, Risks and Open Questions

> Deliverable 9, plus risk analysis and the business/accounting decisions that need your answer before coding.

## 1. Phase 1 scope — Foundation

Goal: a running, secure application shell on a real PostgreSQL database with authentication, RBAC,
settings, the complete schema + integrity SQL, seeded master data, and a dashboard that reads real
(initially empty) data — so every later phase plugs into a working base.

| # | Work item | Output / acceptance criteria |
|---|---|---|
| 1.1 | Project setup | Next.js 16 + TS 5.9 + Tailwind 4, ESLint (incl. import-boundary rules), Prettier, Vitest, Playwright; pinned versions; `.env.example`; README install steps; Docker Compose for local Postgres |
| 1.2 | Database | `schema.prisma` (this design) + initial migration + SQL migration for CHECKs, balance trigger, immutability triggers, partial unique index. Test: inserting an unbalanced entry or updating a posted line fails at DB level |
| 1.3 | Seed | 7 roles, full permission matrix, Super Admin from env (forced password change), company profile, current FY, document sequences, default Chart of Accounts, Cash money account, Main Warehouse, Walk-in Customer, default settings (VAT off; negative stock is not a setting: impossible since 15-12-2026) |
| 1.4 | Core server libs | Prisma singleton (pg adapter), Decimal money helpers + BDT formatting, Asia/Dhaka date helpers, API handler wrapper (errors, Zod, auth, permission, idempotency, audit, request id) |
| 1.5 | Posting engine skeleton | `postJournal`, `nextDocNumber`, `assertPeriodOpen` with full unit + integration tests (used first in Phase 2). `applyMovements` built and tested in Phase 2 |
| 1.6 | Authentication | Login/logout, argon2id, DB sessions, idle/absolute timeout, rate limiting, account lockout, login history, change password, CSRF + security headers in middleware |
| 1.7 | RBAC | `requirePermission()` server guard, `<PermissionGate>` UI, role management screen (permission matrix editor), user management (create, deactivate, reset password, assign role), Super Admin safeguards |
| 1.8 | Layout & navigation | Purple/white design system (tokens, Button, Input, Select, Dialog, Card, Badge, DataTable, MoneyInput, DateInput DD-MM-YYYY), fixed sidebar with all 15 menu items filtered by permission, top bar (logo, notifications, info, settings, profile, logout), responsive collapse |
| 1.9 | Dashboard | All card groups and chart widgets wired to real aggregate queries (they show 0 / empty states until data exists — no hardcoded numbers) |
| 1.10 | Settings foundation | Company profile + logo upload, financial years, invoice prefixes/numbering, VAT config, stock policy, credit defaults, notification toggles; audit log viewer; login history viewer |
| 1.11 | Docs & tests | DEVELOPMENT.md progress, backup/restore scripts drafted, CI script (`lint`, `typecheck`, `test`) |

Menu items for modules built in later phases appear in the sidebar only once their module is delivered
(no dead buttons, per your rule).

**Exit criteria for Phase 1:** clean install from README works; all tests pass; a user with each role sees
only permitted menus/APIs; DB rejects unbalanced or edited ledger rows; dashboard queries run against the DB.

## 2. Remaining phases (unchanged from your plan)
2 Product & Inventory + Purchase · 3 Sales, Customers, Orders, Invoices, Returns, Collections ·
4 Accounting UI, vouchers, expenses/income, statements · 5 SR/DSR, commissions, SMS/email, reports & exports ·
6 Testing hardening, performance, backup/restore drills, deployment.

## 3. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Floating-point creeping in (JS `number`, JSON, chart libs) | wrong totals | Decimal end-to-end; API sends strings; lint rule banning `parseFloat`/`Number()` in money modules; property tests on invoice math |
| Back-dated stock documents invalidate WAC | wrong COGS & profit | Date guard + Admin approval (decision 7); cost-recompute job only with approval |
| Negative stock allowed → WAC undefined | wrong valuation | **Never allowed** (owner's decision 15-12-2026): no setting, no override, database CHECK constraints |
| Concurrency on hot products | oversell / deadlock | Ordered row locks, short transactions, retry on 40001/40P01 |
| Balance queries slow after years of data | slow ledgers/dashboard | Composite indexes; FY-opening snapshots at year close; optional trigger-maintained balance table |
| Data migration from current system / opening balances wrong | books don't tie from day 1 | Opening-balance import wizard (Phase 4) with trial balance check before go-live |
| SMS gateway differences | delivery failures | Provider adapter interface; async queue with retries; logs |
| Users want to "edit" posted invoices | pressure to break rules | Fast reverse-and-copy action: reverses and opens a pre-filled new draft |
| Single server failure | downtime / data loss | Nightly off-site backups, restore drill, optional WAL archiving; local hosting for now (decision 11) |
| Scope size | delays | Strict phase gates, DEVELOPMENT.md tracking, automated tests per module |

## 4. Business decisions (approved 15-12-2026)

The open questions of the design stage were answered by the owner. These decisions are binding for all phases.

| # | Topic | Decision | Where it lives |
|---|---|---|---|
| 1 | DSR model | **Warehouse delivery.** SR/DSR collect orders; the warehouse invoices, prepares and delivers. Van sales stay possible later (`WarehouseKind.VAN`, `TRANSFER_IN/OUT` reserved). | `sales.deliveryStatus / deliveredAt / deliveredById` |
| 2 | VAT | VAT is **off by default**; no input/output VAT is posted; rates are settings, never hard-coded. Only a user with `settings:APPROVE` (Admin) can enable it. | `vat.enabled` (sensitive setting), `VAT_INPUT`/`VAT_OUTPUT` accounts seeded **inactive** |
| 3 | Purchase extra costs | Transport, labour etc. are **capitalised** into inventory by landed-cost allocation (by line value). Operating expenses are recorded separately as expenses. | `purchase_costs`, Phase 2 |
| 4 | Customer overpayment | **Allowed.** Held as a credit balance on the customer's AR sub-ledger (negative AR) and adjusted against future invoices. No separate advance account. | derived from AR lines |
| 5 | Retail | One default **Walk-in Customer** (`WALKIN`, seeded) for retail cash sales; registered customers may buy on cash or credit. | seed |
| 6 | Cash / credit / due | Cash = fully paid at sale; Credit = nothing paid; Due = partly paid. | `sales.paidAtSale`, dashboard |
| 7 | Back-dated stock entries | Originally: need **Admin approval**. **Amended 15-12-2026 (Option A):** refused when any of the products moved after the document's date; entered with today's date instead; refusal audited. See docs/BACKDATED_COSTING.md. | `posting/backdating.ts` |
| 8 | Posting permissions | Configurable per role through the new `POST` action (separate from `CREATE`); approvals through `APPROVE`. | `permissions` |
| 9 | Deletion | Posted financial transactions are never deleted; corrections are reversal entries (`REVERSED` status). Enforced by DB triggers. | integrity migration |
| 10 | Commission | On **net collected sales** (after discounts and sales returns, based on actual collections). Rates configurable; reports per SR/DSR. | `commissions` (basis `NET_COLLECTED_SALES`) |
| 11 | Hosting | **Local development only** for now; deployment-ready with local setup docs (README). | README |
| 12 | Roles | Super Admin, Admin, Accountant, Manager, Sales Manager, Sales Representative, Data Entry Operator. | seed |
| 13 | Import | Excel/CSV import with validation, duplicate detection, preview and error report for products, categories, customers, suppliers, opening stock and customer/supplier/cash & bank opening balances; every opening import needs an independent second-person approval (15-12-2026). | `import_jobs`, per module in Phases 2–4 |
| 14 | Locale | BDT ৳, English, DD-MM-YYYY, Asia/Dhaka, single warehouse. | settings |

**Phase 3 decisions (owner, 15-12-2026; full text in docs/PHASE3_PLAN.md §7):**

| # | Topic | Decision |
|---|---|---|
| Q1 | Selling rates | Only `sales:APPROVE` may change a rate from the resolved price. Any net price below current WAC needs an independent `PRICE_BELOW_COST` approval for every user; maker ≠ checker. |
| Q2 | SR/DSR | Minimal list in Phase 3 (name, type, mobile, active), referenced by orders, invoices and collections. Commission, targets, SR receivables and field cash: Phase 5. |
| Q3 | Orders | No stock reservation; stock on hand and pending order qty are shown; stock is checked when the invoice posts. |
| Q4 | Returns | Only against a posted invoice; qty, net credited price and original cost are validated against the invoice and earlier returns. |
| Q5 | Round-off | Default ±৳1.00, configurable ৳0.00–৳10.00. |
| Q6 | Walk-in Customer | Cash only, credit limit ৳0, paid in full at posting; cannot become a credit customer or be deactivated. |
| Q7 | Receipt | 80 mm thermal receipt through browser print CSS (no 58 mm). |
| Q8 | Discounts | `sales:CREATE`/`EDIT` may give item and invoice discounts; they count in the net price for the below-WAC check. |
| Q9 | Walk-in returns | Always refunded through a money account under the overdraw policy; never credited to the customer; no walk-in collections. |
| Q10 | Round-off setting | Changed only by Admin or Super Admin role holding `settings:APPROVE` (not custom roles); audited; 0–10, default 1.00. |
