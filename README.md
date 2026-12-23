# DMS — Distribution Management System

Wholesale and retail distribution management for a Bangladeshi distributor. It covers products and inventory (weighted average cost), purchases, sales, customers, suppliers, double-entry accounting, SR/DSR and reports.
Currency is BDT (৳), dates are DD-MM-YYYY, and the time zone is Asia/Dhaka.

> **Status:** Phases 1–4 (foundation; products, inventory, purchasing, imports; customers, sales, collections, returns, orders, stock counts; accounting) are complete and merged into `main`. Phase 5 (SR/DSR, commission, staff and salary, SMS / e-mail, targets, reports and exports) is merged too. Phase 6 (security, performance, backup, deployment) is in progress on branch `phase-6`. See [DEVELOPMENT.md](DEVELOPMENT.md) for progress and [docs/](docs) for the design.

## Requirements

| Tool | Version |
|---|---|
| Node.js | 22 or newer |
| PostgreSQL | 16 or newer (server + client tools `pg_dump` / `pg_restore` for backups) |
| npm | comes with Node |

## Local setup

1. **Create the databases** (one for the app and one for automated tests; the test database is wiped by every test run):
   ```sql
   CREATE ROLE dms     LOGIN PASSWORD 'choose-a-strong-password' CREATEDB;   -- owns the tables
   CREATE ROLE dms_app LOGIN PASSWORD 'choose-another-password';             -- the application
   CREATE DATABASE dms_dev  OWNER dms;
   CREATE DATABASE dms_test OWNER dms;
   ```
   `CREATEDB` lets the browser tests create their own `dms_e2e` database.

2. **Configure the environment:**
   ```bash
   cp .env.example .env
   ```
   Put the owner's connection in a second file, `.env.owner` (see *Two database roles* below):
   ```bash
   echo 'DATABASE_OWNER_URL="postgresql://dms:PASSWORD@localhost:5432/dms_dev"' > .env.owner && chmod 600 .env.owner
   ```
   Edit `.env`: set `DATABASE_URL` (role `dms_app`), `TEST_DATABASE_URL` (role `dms`), `TEST_APP_USER` and `TEST_APP_PASSWORD` (role `dms_app`), then choose `SEED_ADMIN_PASSWORD` (at least 10 characters), `SEED_COMPANY_NAME` and `SEED_FY_START`, and set `DMS_DB_WRITE_KEY` to a new random value (`openssl rand -hex 32`). The database accepts approval requests and audit entries only from the application's transactions, which carry this key; without it the application cannot save anything that is audited.
   **Never commit `.env`.** The SMTP credentials also live only in `.env` (SMS is log-only: no SMS provider is approved).

3. **Install, migrate and seed:**
   ```bash
   npm ci
   npm run db:generate         # the database client; needed again after every update
   npm run db:migrate          # creates tables, constraints and integrity triggers; gives dms_app its rights
   npm run db:seed             # roles, permissions, chart of accounts, company, financial year, Super Admin; registers DMS_DB_WRITE_KEY
   ```
   The seed is idempotent: running it again changes nothing that already exists. It creates **configuration only**, never sample business data.

4. **Run:**
   ```bash
   npm run dev                 # http://localhost:3000
   ```
   Sign in as `SEED_ADMIN_USERNAME` with `SEED_ADMIN_PASSWORD`. You must choose a new password on first login.

   For a server, follow [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). For a production-like local run, use `npm run build && npm start`.

### Two database roles

| Role | Used by | Connection | May |
|---|---|---|---|
| Owner (`dms`) | `db:migrate`, `db:seed`, `db:register-write-key`, `db:grant`, `scripts/restore.sh` | `DATABASE_OWNER_URL` in `.env.owner` | Everything on this database |
| Application (`dms_app`) | Web server, worker, `db:verify`, backups | `DATABASE_URL` in `.env` | Read and write rows, nothing else |

- The application's role cannot switch a guard off, change or empty a table, create temporary tables, or delete from tables that hold history. It can delete only from the tables listed in `prisma/seed/app-role.ts`.
- On a production server keep `.env.owner` out of reach of the account that runs the web server and the worker (another system user, mode 600), or put it there only for an update.
- `npm run db:grant` sets the rights again. `db:migrate` and `restore.sh` run it themselves; after a plain `npx prisma migrate deploy` run it by hand.

### Updating an existing installation

After pulling a new phase, apply its migrations and run the seed again. The seed is idempotent: it only adds what is missing, such as the main warehouse and the standard units that came with Phase 2. From Phase 4 on, set `DMS_DB_WRITE_KEY` in `.env` first (`openssl rand -hex 32`); the seed registers it. Start the application only after these steps.

```bash
npm ci
npm run db:generate
npm run db:migrate
npm run db:seed
npm run db:verify
```

**From Phase 5 to Phase 6: the second database role.** Your present role stays the owner; the application gets a new one.

1. Stop the application and the worker. Run `scripts/backup.sh` and copy the file to another disk.
2. As the PostgreSQL superuser: `CREATE ROLE dms_app LOGIN PASSWORD '…';` (a new password).
3. Move the present value of `DATABASE_URL` to `DATABASE_OWNER_URL` in `.env.owner`. In `.env`, set `DATABASE_URL` to the same database with the role `dms_app`.
4. Run the five commands above and `npm run build`, then start the server and the worker.

**Back to Phase 5**, if you must: check out the old version, put the owner's connection into `DATABASE_URL` again, `npm ci`, `npx prisma generate`, and restore the backup of step 1 with the old `scripts/restore.sh`. Then `npm run build`.

If step 2 or 3 is forgotten, `db:migrate` applies the migrations and then stops with a message that says so. No data is changed by this update.

If it stops with `DMS_ATTACHMENTS_NOT_EMPTY`, the until now unused table `attachments` holds rows that this application did not write. Nothing was changed; find out where they come from first.

If `db:migrate` stops with `DMS_UNLINKED_REVERSAL` or `DMS_REVERSAL_NOT_MIRROR`, the books hold a reversal that does not agree with its document or its original entry. The migration that stopped changed nothing. Do not repair it by hand; see docs/PHASE6_PLAN.md §14 and §15.

**From Phase 4 to Phase 5** (tested on a filled Phase 4 database, docs/PHASE5_STEP10_PLAN.md §10):

1. Stop the application. Run `scripts/backup.sh` and copy the file to another disk.
2. Get the new version and compare `.env` with `.env.example`. New: `SMS_DRIVER`, the `SMTP_…` values and `TRUSTED_PROXY_HOPS`. Keep `DMS_DB_WRITE_KEY` as it is.
3. Run the five commands above and `npm run build`. If a migration stops with a `DMS_…` message, nothing of that migration is kept: restore the backup with `scripts/restore.sh` (docs/DATABASE.md §11) before you start the old version again.
4. Start the server **and** the worker (`npm run worker`).
5. The seed adds the new permissions to the standard roles only. Give them to your own roles in Settings → Roles.
6. Create areas, assign customers to their SR / DSR, and add commission rules. An invoice posted earlier keeps the SR / DSR it has.

## Tests

```bash
npm run check          # typecheck + lint + unit & integration tests (uses TEST_DATABASE_URL)
npx next build && npm run test:e2e   # browser tests (Playwright) run against the production build
```
The browser tests start the app on port 3100 against a fresh `dms_e2e` database. The Phase 2 and Phase 3 browser tests continue from the state the earlier tests leave behind, so always run the whole e2e suite together.
### Continuous integration

GitHub Actions (`.github/workflows/ci.yml`) runs on every pull request and every push to `main`. It needs no repository secrets.
- **verify** job:
  - migration order: every new migration must sort after the existing ones, and existing migrations must not change (see DEVELOPMENT.md, *Migration naming rule*);
  - typecheck and lint;
  - unit and integration tests on PostgreSQL 16;
  - migrations on an empty database, with a check that they produce exactly `prisma/schema.prisma`;
  - seed twice, then the ledger checks;
  - production build.
- **e2e** job: the Playwright suite on the production build.

If Playwright cannot find its browser, install it with `npx playwright install chromium`. If a Chromium binary is already installed, point to it with `PW_CHROMIUM_PATH=/path/to/chromium`.

## Backup & restore

- **From the app:** Settings → Backup → *Back up now* (needs the `settings:APPROVE` permission). Backups go to `BACKUP_DIR` (default `./backups`).
- **Contents:** one archive `dms-….tar` with the database, the uploaded files (attachments, logo) and a list of checksums.
- **Nightly:** `deploy/dms-backup.timer` runs `scripts/backup.sh`. It keeps the newest `BACKUP_KEEP` (default 14) backups. Exit code 0: complete. 3: written, but a stored file is missing or changed, or the copy failed; the output says which. 1: no backup.
- **Encrypted:** with `BACKUP_RECIPIENT` (a public key of [age](https://github.com/FiloSottile/age)) every backup is written as `.tar.age`. The server cannot open it; the secret key must be kept elsewhere. **If that key is lost, the backups are lost.**
- **Away from the server:** with `BACKUP_COPY_TO` (a destination of [rclone](https://rclone.org)) the nightly run sends every backup that is not there yet, compares it, and removes copies older than `BACKUP_COPY_DAYS` (default 365). Unencrypted backups are never sent.
- **Warnings:** Settings → Backup warns when the last backup is older than 26 hours, when a copy did not arrive, and when a stored file is missing.
- **Restore** replaces all data, so it is not available in the browser. Stop the app, then run:
  ```bash
  scripts/restore.sh backups/dms-YYYYMMDD-HHMMSS.tar
  scripts/restore.sh backups/dms-YYYYMMDD-HHMMSS.tar.age --key /path/to/dms-backup.key
  ```
  The script asks you to type the database name to confirm. It checks the archive against its checksums before anything changes, puts the files into `UPLOAD_DIR` (existing other files stay), restores the database in a single transaction (all or nothing), applies any pending migrations, runs the ledger checks, and compares the key figures (totals, stock, numbers of documents) with those saved in the backup. `scripts/restore-drill.sh` rehearses all of it next to the running application. Older backups ending in `.dump` hold the database only and can still be restored.
- **Uploaded files** are in `UPLOAD_DIR` (default `./storage/uploads`). Keep it outside the web root and never empty it: `db:verify` reports every missing or changed file. A reverse proxy in front must accept request bodies of 6 MB.
- Database passwords are passed to `pg_dump`/`pg_restore` through environment variables, never on the command line.

## Loading your existing data

Go to **Products → Data Import** and load the files in this order:
1. categories
2. products
3. suppliers and customers
4. opening stock
5. supplier and customer opening balances
6. cash & bank opening balances (the money in each cash, bank and mobile-banking account)

Download the CSV template for each type there. Every file is checked first, and you see a preview with every problem, plus a downloadable error report, before anything is saved. Opening stock and opening balances post to the books on the opening date you choose (normally your go-live date).

Opening stock and all opening balances are **submitted for approval**. They post only when a second person with accounting approval rights (an Accountant or Admin, neither the uploader nor the submitter) approves them under **Stock → Approvals** or on the import page. The file is checked again on submission and on approval. Supplier payments are blocked until the paying account has enough money (setting *Payments that would take a cash or bank account below zero*, default **Block**). Enter the opening cash before the first payment.

## Ledger integrity check

```bash
npm run db:verify
```
This rebuilds every control figure from the immutable journal and stock ledgers: balanced entries, trial balance, party sub-ledgers, reversals, inventory quantity and value. It exits with code 1 if anything disagrees. Run it after a restore and periodically, for example after the nightly backup.

## Messaging worker

```bash
npm run worker
```
Run it as a second, always-on process next to `npm start` (for example a second systemd service or PM2 app), with the **same** `.env`: it uses `DATABASE_URL` and `DMS_DB_WRITE_KEY`, because the database accepts message updates and audit rows only from the application. Postings queue their messages in the same transaction; the worker sends them afterwards, retries after 1, 2, 4 and 8 minutes and marks a message failed after five attempts (a message queued again by hand is retried every 16 minutes). If the worker is stopped, messages wait; no posting fails. Stop it with SIGTERM: it finishes the current round first. A worker stopped in the middle of a send can, after a restart, send that one message a second time.

- **SMS** is log-only (`SMS_DRIVER="log"`): no SMS provider is approved, so SMS are written to the delivery log and the worker's output (mobile masked, no text) and are never sent. Any other `SMS_DRIVER` stops the worker.
- **E-mail** goes through SMTP when `SMTP_HOST`, `SMTP_FROM` (and, if the server needs them, `SMTP_USER` / `SMTP_PASSWORD`) are set. Without `SMTP_HOST`, e-mail is "not configured" and none is queued. The worker never prints or stores these values; a failed send keeps only a short reason.
- **State of each message:** the delivery log at `/messaging`; a failed message can be queued again there. Settings → Notifications shows whether e-mail is configured. The web server and the worker both read these variables, so restart both after a change.

## Useful scripts

| Command | What it does |
|---|---|
| `npm run dev` / `build` / `start` | Development server, production build, production server |
| `npm run worker` | Messaging worker (sends queued SMS — log-only — and e-mail); run next to `npm start` |
| `npm run typecheck` / `lint` | TypeScript and ESLint (including the rule that only the posting engine writes ledgers) |
| `npm run test` / `test:unit` / `test:integration` / `test:e2e` | Automated tests |
| `npm run test:scale` | Reports on two years of synthetic data: totals against the ledger, and speed (about 20 minutes; wipes `TEST_DATABASE_URL`) |
| `npm run test:load` | 20 users at once on that database, over HTTP, with large logs (about 4 minutes; run `npm run build` and `npm run test:scale` first, with the same `TEST_DATABASE_URL`) |
| `npm run db:migrate` | Apply pending migrations, then `db:grant` |
| `npm run db:grant` | Give the application's database role exactly its rights (repeatable) |
| `npm run db:seed` | Seed configuration (idempotent) |
| `npm run db:verify` | Ledger integrity check |
| `npm run db:register-write-key` | Record `DMS_DB_WRITE_KEY` in the database (the seed does it too); to rotate, put the old key in `DMS_DB_WRITE_KEY_PREVIOUS` |
| `npm run db:check-migrations` | Check that new migrations sort after the existing ones and that existing migrations are unchanged |

## Security notes for going live

[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) is the guide for a server, with services, HTTPS, backups and the list of checks before the first real entry.

- Turn off PostgreSQL's logging of query parameters: `log_parameter_max_length` and `log_parameter_max_length_on_error` must both be `0` (commands in docs/DATABASE.md, "Limits of the database protection"). The server, the worker and `npm run db:verify` warn until they are.
- Serve over **HTTPS** only, behind a reverse proxy (Nginx or Caddy). The session and CSRF cookies are marked `Secure` when `NODE_ENV=production`, so plain HTTP logins will not work.
- Set `APP_URL` to the public URL. State-changing requests from any other origin are rejected.
- **HTTPS only (HSTS).** In production the app tells browsers to use HTTPS for one day after each visit. After the first weeks without trouble set `HSTS_MAX_AGE="31536000"` (one year) and restart. A browser that has seen it cannot be told to go back to HTTP. Do not let the proxy send a second `Strict-Transport-Security` header, and let it pass the app's `Content-Security-Policy` unchanged.
- **Client address (OD-17).** The app takes the client address from the right of `X-Forwarded-For`, past `TRUSTED_PROXY_HOPS` proxies (default 1). Every proxy must **append** the address it received the request from — Nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` (or `$remote_addr` on the only proxy); Caddy's `reverse_proxy` sets it by default (it replaces a value from an untrusted client). Set `TRUSTED_PROXY_HOPS` to the number of such proxies. **Do not expose the app directly** (without a proxy): Next.js keeps a client-sent `X-Forwarded-For`, so the login rate limit, login history and audit entries would record a forged address.
- Use a strong, unique database password and do not expose PostgreSQL to the internet.
- Keep `DMS_DB_WRITE_KEY` only in the server's environment, separate from anyone who has database access; rotate it if it may have leaked.
- Run the worker as its own always-on process, and restart it together with the server after an update or a change in `.env`.
- Run the server and the worker with the application's role only (*Two database roles*); `npm run db:verify` fails when `DATABASE_URL` is the owner.
- The full list of known limits: docs/PHASE5_STEP10_PLAN.md §11.4.
- Keep `.env`, `storage/` and `backups/` out of version control and readable only by the app user.
- Posted financial records cannot be edited or deleted, even directly in SQL: database triggers refuse it. Corrections are made by reversal entries.

## Project layout

```
docs/            design: architecture, database & ERD, workflows, phase plan
prisma/          schema, migrations (incl. integrity triggers), seed
scripts/         backup.sh (backup.ts), restore.sh, restore-drill.sh, verify-ledgers.ts
deploy/          example files for a server: systemd services, nightly backup, Caddy
src/app/         pages (App Router) and REST API under /api/v1
src/server/      server-only code: auth, http handler, posting engine, modules
src/components/  UI components
src/lib/         shared code: money, dates, permissions, settings registry
tests/           unit, integration (real PostgreSQL) and e2e (Playwright)
```
