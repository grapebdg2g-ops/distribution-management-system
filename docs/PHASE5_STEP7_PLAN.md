# Phase 5 Step 7 — Messaging (M6): templates, opt-out, dedup, outbox, SMTP, SMS log-only driver, worker, three events: plan

> **Status:** APPROVED 22-12-2026 — the owner accepted OD-18 – OD-24 as recommended and authorized implementation ("Accept and implement"). **7a implemented 22-12-2026 (`23fcc86`) and approved 22-12-2026 (§13)**; **7b implemented 22-12-2026 (`e53d351`, §14) and approved 22-12-2026**; **7c implemented 22-12-2026 (`853534c`, §15) and approved 22-12-2026**. Step 7 is complete. Plan written at `e2c39ef`.
>
> **Parent plan:** `docs/PHASE5_PLAN.md` §4 M6, P5-Q15 – Q17, §15 row 7. Tags: **[P5-Q·]** = owner approved; **[RECOMMENDED]** = a technical way of carrying out an approved item, adding no business rule; **[OWNER DECISION OD-·]** = §10, needs the owner's answer.
>
> **Standing rules repeated:** SMS stays **log-only in every environment** (P5-Q15; no provider approved). No test, CI job or E2E run sends a real SMS or e-mail. Credentials only in environment variables, never in the database, logs, audit, API answers, errors or the repository. Business postings never fail because of messaging (P5-Q17).

---

## 1. Scope

From the approved M6:

1. **Channels:**
   - SMTP e-mail (P5-Q15).
   - SMS through an adapter interface with a **log-only driver** (development, tests, CI and production). No real provider.
2. **Three events** (P5-Q16):
   1. **Low-stock alert → staff**, when the Phase 3 in-app low-stock notification fires.
   2. **Payment received → customer**, when a collection is posted. This covers office collections and field collections, because both go through `createSalesPayment`.
   3. **Due reminder → customers, manual bulk**: filters, preview, queue; opted-out customers skipped and shown as skipped.
3. **Templates** per event and channel: placeholders validated, preview, edited with `messaging:EDIT`.
4. **Opt-out:** two flags per customer (SMS, e-mail); changes audited.
5. **Duplicate prevention:**
   - A deduplication key per message, unique in the database.
   - Repeated bulk reminders to the same customer and channel are refused within a configurable window.
6. **Outbox and worker** (P5-Q17):
   - The message row (`QUEUED`) is written in the business transaction.
   - `npm run worker` sends it afterwards: row lock, retries with exponential back-off, `SENT` / `FAILED`, sanitised error.
   - The worker uses `DMS_DB_WRITE_KEY` from the server environment. No new database user.
7. **Delivery log** screen and CSV (`messaging:VIEW`).

**Out of scope** (P5-Q16):
- Invoice-posted and commission-statement messages.
- A real SMS provider.
- Showing the menu (`DELIVERED_PHASE` stays 4 until Step 9).
- PDF, XLSX and the Reports menu (Step 8).

---

## 2. What exists today (checked 22-12-2026)

| Item | State |
|---|---|
| Tables | Phase 1 `message_templates` (code, channel, subject, body, active; unique code + channel) and `sms_logs` (model `MessageLog`: channel, recipient, subject, body, template code, entity, status `QUEUED`/`SENT`/`FAILED`, provider ref, error, attempts, sent at). Unused by any code; no rows expected (checked in the upgrade test) |
| Enums | `Channel` (SMS, EMAIL), `MessageStatus` (QUEUED, SENT, FAILED) |
| Permission | `messaging` (VIEW, CREATE, EDIT, DELETE). Seed: Admin all; Manager VIEW / CREATE / EDIT; Sales Manager VIEW / CREATE; Accountant none |
| Settings | `notify.lowStock` (in-app); Phase 1 placeholders `notify.smsInvoice`, `notify.emailInvoice` (invoice messages: **not in Phase 5**), `notify.smsPayment` (default off), `notify.dueReminderDays` (default 7). None is read by any sending code |
| Contacts | Customer `mobile` (required) and `email` (optional); user `mobile` and `email` (optional) |
| Hooks | `notifyLowStock()` runs after commit (sales posting); `createSalesPayment(tx, …)` is the one receipt path (office collection and field-collection posting) |
| Nav | "SMS & Email" `/messaging`, `messaging` module, `phase: 5` (hidden) |
| Libraries | No SMTP library. `tsx` (devDependency) already runs the production scripts (`db:verify` and others) |

---

## 3. Database (one forward-only migration pair; no existing migration changed)

**3.1 Enum migration** `…_phase5_messaging_enums` (enums before use, as in Steps 1 and 6a):
- `MessageEvent`: `LOW_STOCK`, `PAYMENT_RECEIVED`, `DUE_REMINDER`.
- `MessageStatus` gains `SENDING` (claimed by the worker).

**3.2 Main migration** `…_phase5_messaging` — additive only:

| Object | Change |
|---|---|
| `customers` | `smsOptOut`, `emailOptOut` boolean, default false |
| `message_templates` | `event` (MessageEvent), `updatedById`; Phase 1 `code` kept and set to the event name; seeded default templates (§5) |
| `sms_logs` (outbox and delivery log; name kept) | `event`, `dedupKey` **unique**, `customerId` / `userId` (recipient), `batchId`, `nextAttemptAt`, `claimedAt`, `lastError` (sanitised, ≤ 300 characters); index on (`status`, `nextAttemptAt`) |
| `message_batches` (new) | Due reminder batch: number `MSG-…`, filters, channel(s), counts queued / skipped by reason, created by / at |
| Guard `sms_logs_guard` | No DELETE or TRUNCATE. Recipient, body, subject, event, dedup key, entity and created-by never change. Status only QUEUED → SENDING → SENT / FAILED / QUEUED (retry); attempts only go up |
| Guards on `message_batches` and template history | Batches immutable; template changes audited by the app |
| `db:verify` | 47 → 49: (a) no SENT row without `sentAt`, no FAILED without `lastError`, attempts within the limit; (b) no two non-failed rows with one dedup key, and the guard present and enabled |

**Recipient and body are stored as sent** (the rendered text). The log is a record of what was sent, not re-rendered later.

---

## 4. Sending architecture

```
business transaction ──▶ enqueue(tx, …) ──▶ sms_logs QUEUED   (fails only if the business data is wrong)
                                              │
npm run worker (separate process) ── claim FOR UPDATE SKIP LOCKED ── driver.send ── SENT / retry / FAILED
```

- **`enqueue()` never throws because of messaging:**
  - An event that is off, an opt-out, a missing address, a dedup hit or a channel that is not configured is simply not queued.
  - It runs inside the business transaction, so a rolled-back posting leaves no message.
- **Low stock** already runs after commit; its enqueue uses its own transaction, and a failure there is caught, exactly as the in-app notice is today.
- **Worker** (`src/worker/messaging.ts`, `npm run worker` → `tsx`):
  - Polls every 5 seconds and claims up to 20 due rows with `FOR UPDATE SKIP LOCKED` (`QUEUED` → `SENDING`, `claimedAt`).
  - Sends, then marks `SENT`, or puts the row back to `QUEUED` with the next attempt time.
  - Back-off 1, 2, 4, 8, 16 minutes; `FAILED` after 5 attempts.
  - A row left in `SENDING` for more than 10 minutes (worker stopped mid-send) goes back to `QUEUED`; this can send one message twice, which is stated in the docs.
  - Stops cleanly on SIGTERM.
- **Drivers** (adapter interface `send(message) → { providerRef }`):
  - **SMS `log`** — the only SMS driver. `SMS_DRIVER` must be `log` (or unset); any other value stops the worker at start-up with a clear message. It writes one line (masked mobile, event, message id, length) to the worker log and returns `providerRef = "LOG_ONLY"`. Nothing leaves the machine.
  - **E-mail `smtp`** — `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`. Without `SMTP_HOST` the e-mail channel is *not configured* (OD-19).
  - **Tests** use the library's in-memory JSON transport: no network, no real e-mail.
- **Redaction:**
  - Errors are reduced to a short reason before storing, with no host, user, password, token or stack.
  - Settings and API answers show only "configured / not configured".
  - A test feeds credentials into failures and checks the log, audit, API and database.

---

## 5. Events, templates and placeholders

| Event | Recipients | Trigger | Settings | Placeholders | Dedup key |
|---|---|---|---|---|---|
| LOW_STOCK | Active users with `stock:VIEW` who have an e-mail / mobile | Same moment as the in-app low-stock notice | `notify.lowStockEmail`, `notify.lowStockSms` (new, default off); still needs `notify.lowStock` and `stock.lowStockAlerts` | `{{product_code}}`, `{{product_name}}`, `{{qty}}`, `{{min_stock}}`, `{{unit}}`, `{{company}}` | `LOW_STOCK:{posting document id}:{product}:{user}:{channel}` (the caller passes the posted document) |
| PAYMENT_RECEIVED | The collection's customer, unless opted out | `createSalesPayment` (office and field collection) | `notify.smsPayment` (existing), `notify.emailPayment` (new); default off | `{{customer_name}}`, `{{receipt_no}}`, `{{amount}}`, `{{date}}`, `{{due}}` (customer balance after the receipt), `{{company}}` | `PAYMENT_RECEIVED:{receipt id}:{channel}` |
| DUE_REMINDER | Customers chosen in the bulk screen | Manual (`messaging:CREATE`) | `messaging.reminderRepeatDays` (new, default 7) | `{{customer_name}}`, `{{due}}`, `{{oldest_due_date}}`, `{{overdue_days}}`, `{{company}}` | `DUE_REMINDER:{batch}:{customer}:{channel}`; the repeat window is checked against earlier batches |

- **Templates** (`/messaging/templates`, `messaging:EDIT`):
  - One per event and channel (6), seeded in English with the placeholders above.
  - Unknown placeholders are refused; preview uses sample values.
  - SMS shows its length and segment count (GSM-7 160 / Unicode 70), so Bangla text is counted correctly.
  - Changes are audited with before / after text.
- **Amounts** use the existing `formatBDT`; dates DD-MM-YYYY.

---

## 6. Due reminders (bulk)

`/messaging/reminders` (`messaging:CREATE`):
1. **Filters:**
   - Area, SR/DSR, overdue days (default `notify.dueReminderDays`), minimum due.
   - SR self-service is refused.
   - A Sales Manager sees the customers their customer permissions allow (the same scoping as the customer list).
2. **Preview:** the customer, due, oldest due date and channel, each marked **will send**, or **skipped** with a reason: opted out, no e-mail, reminded within N days, channel not configured.
3. **Queue:**
   - Creates one `MSG-` batch and the messages, at most 500 customers per batch.
   - The queued result shows the skipped customers too.
   - Audited `QUEUE` with counts only, no names or amounts.

---

## 7. Screens and API (menus stay hidden; reached by URL)

| Page | Permission | Content |
|---|---|---|
| `/messaging` | `messaging:VIEW` | Delivery log: date, event, channel, recipient (masked: `017••••5678`, `r•••@example.com`), status (SMS: **"Logged only — no SMS provider"**, OD-20), attempts, last error; filters; CSV (`messaging:VIEW`, audited `EXPORT`); body visible on the row detail |
| `/messaging/templates` | `messaging:VIEW` (edit: `EDIT`) | §5 |
| `/messaging/reminders` | `messaging:CREATE` | §6; batch list and detail |
| Customer form / page | `customers:EDIT` | Two opt-out switches; audited `UPDATE` with before / after flags |
| Settings → Notifications | Admin (settings) | New switches; e-mail channel *configured / not configured*; SMS *log-only* |
| Retry a FAILED message | `messaging:CREATE` (OD-21) | Back to `QUEUED`, attempts kept, audited |

API under `/api/v1/messaging/…` with the same permissions; every handler refuses SR self-service.

---

## 8. Sub-steps (each: tests, docs, push, green CI, **owner review before the next**, as in Step 6)

| Sub-step | Work |
|---|---|
| **7a** | Migrations, schema, guards, `db:verify` checks; outbox (`enqueue`), drivers (SMS log, SMTP), worker, redaction; settings keys; seeded templates; tests (no network) |
| **7b** | The three events wired: low stock, payment received (office + field collection), due-reminder service; templates screen; customer opt-out; tests |
| **7c** | Reminders screen, delivery log and CSV, retry, settings section; E2E; endpoint walk re-run; regression; docs (DEVELOPMENT, DATABASE §12, WORKFLOWS §11, README worker section) |

---

## 9. Tests

- **Unit:** placeholder validation and rendering; SMS segment count (GSM-7 / Unicode); masking; error sanitising; back-off.
- **Integration:**
  - A message is queued in the posting's transaction, and nothing is queued when the posting rolls back.
  - Opt-out per channel; dedup unique (twice the same event → one row); the reminder window.
  - Worker: two workers in parallel never send one row twice; retry then FAILED after 5; a stale `SENDING` row is reclaimed.
  - SMTP through the in-memory transport; with `SMS_DRIVER` other than `log`, the worker refuses to start.
  - Credentials never appear in the log, audit, API or database.
  - Guards (UPDATE / DELETE / TRUNCATE refused); `db:verify` new checks reported when broken.
  - Permissions per route; SR self-service refused.
  - A posting with the worker stopped succeeds.
- **E2E:**
  - Opt-out on a customer.
  - A collection queues a payment message, then the worker run in the test (log driver, in-memory e-mail) marks it SENT / logged.
  - A bulk reminder skips the opted-out customer.
  - The template preview.
  - A Sales Manager can queue; Data Entry cannot open `/messaging`.
- **Upgrade:** Step 6 head → Step 7 on a scratch database with data; `sms_logs` / `message_templates` checked empty before.

---

## 10. Owner decisions

| # | Question | Options | Recommendation |
|---|---|---|---|
| **OD-18** | **SMTP library** (new dependency; parent §15 puts the library audit under owner approval) | (a) `nodemailer` 10.6.10, exact pin, MIT-0, no dependencies; `@types/nodemailer` 8.0.2 as devDependency; `npm audit` must stay 0. (b) A hand-written SMTP client — more code to secure; not recommended | **(a)** |
| **OD-19** | **E-mail when SMTP is not configured** (development, CI, a server without SMTP) | (a) E-mail is *not configured*: events do not queue e-mail; the bulk preview shows "skipped: e-mail not configured"; settings show it. (b) Queue anyway; the worker marks them FAILED "not configured" | **(a)** — no misleading failures, nothing waits for a server that will never send |
| **OD-20** | **Status shown for log-only SMS** | (a) Stored `SENT` with provider ref `LOG_ONLY`, shown everywhere as **"Logged only — no SMS provider"**. (b) New status `LOGGED` | **(a)** — when a provider is approved later, nothing in the data model changes |
| **OD-21** | **Retry of a FAILED message** | (a) `messaging:CREATE` may put a FAILED message back to the queue (same row, audited). (b) No manual retry | **(a)** |
| **OD-22** | **Phase 1 invoice settings** `notify.smsInvoice` / `notify.emailInvoice` (invoice messages are not in Phase 5, P5-Q16) | (a) Keep the keys and stored values; show them disabled with "Not available in Phase 5". (b) Leave them as they are (they do nothing). (c) Remove them | **(a)** — no switch that pretends to work |
| **OD-23** | **Worker audit rows** (M6: the worker writes audit rows through the attested path) | (a) The worker audits only final `FAILED` messages and its own start / stop; the delivery log (guarded) is the record of each send. (b) One audit row per send attempt | **(a)** — (b) would fill the audit log with routine rows |
| **OD-24** | **Low-stock staff recipients** | (a) Active users with `stock:VIEW` and an e-mail / mobile, all of them; no per-user opt-out in Phase 5. (b) Add a per-user opt-out | **(a)** — the switches in settings turn the whole event off; nothing new beyond M6 |

No other decision is needed: everything else carries out P5-Q15 – Q17 and M6.

---

## 11. Risks

| Risk | Level | Mitigation |
|---|---|---|
| A real message is sent from a test | High (owner rule) | Only the log driver exists for SMS; e-mail tests use the in-memory transport; CI has no `SMTP_*`; a test asserts no network transport is created without `SMTP_HOST` |
| Credentials leak through errors | Medium | Sanitising and the redaction test (§4) |
| Worker stops mid-send → duplicate | Low | Stale `SENDING` reclaimed after 10 minutes; at most one duplicate; stated in docs |
| Messaging slows postings | Low | Enqueue is one insert in the transaction; sending is in the worker |
| Wrong or private data in a message | Medium | Placeholders whitelisted per event; customer messages carry only their own data; delivery log masked and behind `messaging:VIEW` |

---

## 12. Declarations

- **Migrations:** one forward-only pair, additive. No existing migration edited.
- **Dependency:** the only new one is OD-18 (a), if approved.
- **Owner decisions:** no earlier owner decision is changed.
- **Tests:** none disabled, skipped or weakened.
- **Messaging stays off by default:**
  - SMS log-only everywhere; no real SMS or e-mail is sent in tests, CI or E2E.
  - Credentials only in environment variables.
- **Databases:** the development database is not touched; scratch databases are created only for checks and dropped afterwards.
- **Repository and PR:** the repository stays public; PR #4 stays Draft; no merge; no push to `main`. Step 8 is not started without the owner's approval.

---

## 13. Implementation record — 7a (22-12-2026)

Owner decisions **OD-18 – OD-24 accepted as recommended** ("Accept and implement", 22-12-2026).

**Delivered (§8 row 7a):**
- **Dependency (OD-18):** `nodemailer` **10.6.10** (exact pin, MIT-0, no dependencies) and `@types/nodemailer` **8.0.2** (devDependency). `npm audit`: 0 vulnerabilities.
- **Migrations** `20261222000100_phase5_messaging_enums` and `20261222000200_phase5_messaging` (docs/DATABASE.md §12). Schema diff empty; 38 migrations in order, existing ones unchanged.
- **Outbox** `src/server/modules/messaging/outbox.ts`: `enqueueMessages(tx, drafts)` in the caller's transaction, inside a savepoint, so a refused message never fails the posting. It skips with a reason: template off, e-mail not configured (OD-19), no valid mobile, no e-mail address, already queued, could not queue.
- **Drivers** `drivers.ts`:
  - SMS **log-only** (one line with the mobile masked, no text; provider reference `LOG_ONLY`);
  - SMTP e-mail through nodemailer (no transport is created without `SMTP_HOST`);
  - `defaultDrivers()` refuses any `SMS_DRIVER` but `log`.
- **Configuration** `config.ts`: `SMS_DRIVER`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`; errors name the variable, never the value; the status shown is only configured / not configured / invalid.
- **Worker** `worker.ts` + `src/worker/main.ts`, `npm run worker` (`tsx --conditions=react-server`):
  - stale `SENDING` reclaimed after 10 minutes;
  - claim of 20 with `FOR UPDATE SKIP LOCKED`;
  - back-off 1, 2, 4, 8, 16 minutes; `FAILED` after 5;
  - audits only `MESSAGE_FAILED` (event, channel, attempts, sanitised reason — no recipient or text) and `WORKER_START` / `WORKER_STOP` (OD-23);
  - SIGTERM finishes the round, then stops.
- **Helpers** `src/lib/messaging.ts`: placeholders per event, validation, rendering, sample values, SMS length (GSM-7 / Unicode), masking, Bangladesh mobile and e-mail checks, error sanitising, back-off, status label "Logged only — no SMS provider" (OD-20).
- **Settings:**
  - new `notify.lowStockEmail`, `notify.lowStockSms`, `notify.emailPayment`, `messaging.reminderRepeatDays` (all off / 7 by default);
  - `notify.smsInvoice` and `notify.emailInvoice` shown read-only "Not available in Phase 5", and the server refuses a change (OD-22);
  - section renamed "SMS / Email".
- **`db:verify` 47 → 49.**
- **Docs:** README "Messaging worker", `.env.example` (`SMS_DRIVER="log"`, SMTP block; the unused Phase 1 placeholders `SMS_PROVIDER`, `SMS_API_URL`, `SMS_API_KEY`, `SMS_SENDER_ID` removed, because no provider is approved and they did nothing), docs/DATABASE.md §12.

**Technical choices made while building (no business rule added; reported for review):**
1. The sanitised reason is stored in the existing Phase 1 column `sms_logs.error` (the plan called it `lastError`); no second column.
2. A column `attemptLimit` (5) carries OD-21's "attempts kept": a manual re-queue raises the limit by 5, and the guard allows nothing else.
3. Reminder batch numbers `MSG-000001` use a database sequence, not the financial-year document numbering: a batch is not an accounting document, so a closed or locked year must not block a reminder. A rolled-back batch can leave a gap in these numbers.
4. All writes to `sms_logs`, `message_batches` and `message_templates` need the application's attested transaction (the write key), like approvals and audit rows. Templates cannot be inserted or deleted outside a migration.
5. Test wipe (`tests/helpers.ts` `freshDb`): it truncates every table, which would also empty `message_templates` through its foreign key to `users`. The wipe now copies the six templates and puts them back in the same transaction, without the editor. Test databases only.
6. 7a wires no event yet: nothing in the application calls `enqueueMessages` until 7b, so the worker has nothing to send in normal use.

**Tests (no real SMS or e-mail; e-mail through nodemailer's in-memory JSON transport):**
- `tests/unit/messaging.test.ts` (11): placeholders, rendering, segments, masking, recipients, sanitising (secret, host, IP, URL, address, token, stack line removed), back-off, labels, configuration.
- `tests/integration/phase5-messaging-outbox.test.ts` (15):
  - queued in the transaction, and none after a rollback; dedup; e-mail not configured / configured; invalid recipients; template off;
  - a refused message does not fail the posting;
  - guards on all three tables (unattested write, delete, truncate, change of text or recipient, invalid state change, wrong recipient kind);
  - log-only SMS (masked log line, no text); `SMS_DRIVER` refused;
  - SMTP send, and no transport without `SMTP_HOST`;
  - retry timing then `FAILED` with a sanitised reason and one audit row free of credentials, recipient and text; manual re-queue only with attempts kept and +5;
  - three parallel claims never overlap;
  - stale reclaim, and fail when no attempt is left;
  - settings OD-22;
  - `db:verify` passes, and reports a disabled guard.
- Counts of `db:verify` checks in four existing tests updated from 47 to 49.

**Results (22-12-2026):**
- `tsc --noEmit` and `eslint .` clean; `next build` OK.
- vitest **777 / 777** (70 files); E2E **66 / 66**.
- `db:verify` **49 / 49** on the test and E2E databases; `db:check-migrations` 38 in order, existing unchanged.
- Fresh scratch database: 38 migrations, schema diff empty.
- **Upgrade** of a copy of the Step 6 E2E database (36 migrations, real Step 1–6 data): 36 → 38, schema diff empty, `migrate status` up to date, seed twice, `db:verify` 49 / 49. Journal entries, lines, customers, audit rows and salary sheets unchanged; six templates present; no customer opted out.
- **Pre-check:** a copy with one row in `sms_logs` is refused with `DMS_MESSAGING_MIGRATION`, and the migration is not recorded as applied.
- Worker run against the scratch database: started, audited `WORKER_START` / `WORKER_STOP`, stopped cleanly on SIGTERM; `SMS_DRIVER=twilio` refused at start-up.
- Scratch databases dropped; the development database was not touched.

---

## 14. Implementation record — 7b (22-12-2026)

Started on the owner's approval of 7a ("Approve 7a", 22-12-2026). No migration: 7b uses the tables, guards and settings of 7a.

**Delivered (§8 row 7b):**
- **Payment received → customer** (`src/server/modules/messaging/events.ts` `queuePaymentReceived`):
  - queued inside the collection's transaction (`createSalesPayment`) for an office collection and for a posted field collection; a rolled-back collection leaves no message;
  - switches `notify.smsPayment` / `notify.emailPayment` (both off by default); the customer's opt-out per channel; e-mail only when configured (OD-19);
  - values: customer name, receipt number, amount, date, balance due after the payment, company name;
  - one message per receipt and channel (`PAYMENT_RECEIVED:{payment}:{channel}`).
- **Low stock → staff** (`queueLowStock`, called by `notifyLowStock`):
  - at the same moment as the in-app notice, after the sale or the approved stock adjustment has committed, so it never undoes the posting;
  - the same people as the in-app notice: active users who can view stock, and Super Admins; SMS to their mobile, e-mail to their e-mail address;
  - switches `notify.lowStockSms` / `notify.lowStockEmail` (off by default), and needs the in-app "Notify on low stock" on, as the setting's help text says;
  - one message per document, product, user and channel.
- **Due reminders** (`reminders.ts`), API only in 7b; the screen is 7c:
  - `POST /api/v1/messaging/reminders/preview` (nothing queued), `POST /api/v1/messaging/reminders` (queue), `GET /api/v1/messaging/reminders` (batches); `messaging:CREATE`, and the service also needs `customers:VIEW`; SR self-service refused;
  - filters: channels, area, SR / DSR, overdue days (default `notify.dueReminderDays`), minimum due;
  - each customer and channel marked will send, or skipped: opted out, e-mail not configured, template off, no valid mobile, no e-mail address, reminded recently (`messaging.reminderRepeatDays`);
  - queue: one `MSG-000001` batch and its messages in one transaction; the batch's queued count equals the messages; at most 500 customers; audited `QUEUE` with the batch number, channels and counts only (no names or amounts).
- **Templates** (`templates.ts`, `/messaging/templates`, `GET /api/v1/messaging/templates`, `PATCH /api/v1/messaging/templates/{id}`):
  - list with `messaging:VIEW`; change subject, text and on / off with `messaging:EDIT`;
  - only the placeholders of the event; SMS at most 1,000 characters, e-mail 2,000, subject 200 and required for e-mail;
  - preview with sample values and the SMS length in parts;
  - audited `UPDATE` with the text before and after.
- **Customer opt-out:** two switches "No SMS" and "No e-mail" on the customer form (`customers:EDIT`), shown on the customer page; audited in the customer's `UPDATE` (before / after). Left out of a request, the stored choice is kept.

**Interpretations made while building (no new business rule; reported for review):**
1. A payment taken **at the sale** gets no payment message: it is part of the invoice, and invoice messages are not in Phase 5 (OD-22). The **Walk-in Customer** is never messaged. Only office collections and posted field collections are "payment received".
2. **Balance due** in the payment message is the customer's receivable after the payment (the figure on the customer list). When the customer holds an advance, it shows ৳ 0.00, not a negative figure.
3. **Due** in a reminder is the same receivable. **Overdue days** count from the oldest unpaid invoice, or, when no invoice is unpaid, from the opening balance date. A customer with a balance but neither is not listed. Inactive customers are not listed.
4. **Reminded recently** counts per channel, and a message that `FAILED` does not count, so it can be reminded again.
5. **Sales Manager scoping:** office users see every customer on the customer list, so a Sales Manager can remind every customer. Only SR / DSR self-service accounts are scoped there, and reminders refuse them.
6. The **500 limit** counts every customer in the selection, skipped ones included; a larger selection is refused with a request to narrow the filters, rather than cut silently.
7. Only **one batch is queued at a time** (a database lock while queueing), so two users cannot remind the same customers twice inside the repeat window.
8. The batch row keeps the filters and the list of skipped customers and reasons, so the queued result can show them; the audit row keeps counts only (§6).
9. Staff without a mobile or e-mail address are left out of low-stock messages on that channel, with no log row.

**Observation for the owner (no change made):** the taka sign `৳` is not in the GSM-7 SMS alphabet, so every SMS that shows an amount is sent as Unicode, 70 characters per part (67 when split): the default payment SMS is two parts. The templates page shows the parts for each text. While SMS stay log-only this costs nothing; it matters only when an SMS provider is approved later (writing "Tk" in place of `৳` in the template would keep it to GSM-7).

**Tests (no SMS or e-mail sent; nothing is delivered, no worker runs):**
- `tests/integration/phase5-messaging-events.test.ts` (14):
  - payment received: off by default; office collection SMS with receipt, amount and balance after it; e-mail only when configured; opt-out per channel; none for a payment at sale or the Walk-in Customer; posted field collection; a queueing failure never fails the collection;
  - low stock: in-app only by default; with the switches on, the right staff and channels, none to users without stock view; approved stock adjustment;
  - due reminders: preview reasons and filters (default overdue days, minimum due, area, SR / DSR), nothing queued by a preview; queue with batch number, counts equal to the messages, audit free of names and amounts; repeat window; permissions (VIEW-only, no customer view, Sales Manager allowed, SR self-service refused);
  - templates: placeholders, lengths, e-mail subject, audit before / after, template off stops queueing, API permissions;
  - customer opt-out: saved, kept when left out, audited.
- The template preview's sample amounts now carry the same space as real messages (`৳ 5,000.00`).

**Results (22-12-2026):**
- `tsc --noEmit` and `eslint` clean; `next build` OK.
- vitest **791 / 791** (71 files); E2E **66 / 66**.
- `db:verify` **49 / 49** on the test and E2E databases; `db:check-migrations` 38 in order, existing unchanged; no new migration.
- Templates page, edit dialog (preview, SMS parts) and the customer form's opt-out switches checked in the built app on the E2E database.

---

## 15. Implementation record — 7c (22-12-2026)

Started on the owner's approval of 7b ("Approve 7b, start 7c", 22-12-2026). No migration and no new dependency.

**Delivered (§8 row 7c):**
- **Delivery log** (`/messaging`, `/messaging/messages/{id}`; `src/server/modules/messaging/log.ts`; `messaging:VIEW`):
  - date, event, channel, masked recipient, status, attempts, last error; the text is on the detail page;
  - filters: event, channel, status, date range, reminder batch; "Sent" and "Logged only — no SMS provider" (OD-20) are separate filters;
  - the full recipient and the provider's reference never leave the server, in the pages, the API or the CSV;
  - CSV of the filtered log: masked, without message text, at most 10,000 rows, audited `EXPORT` with the filters and row count.
- **Retry** (OD-21; `POST /api/v1/messaging/messages/{id}/retry`; `messaging:CREATE`): a `FAILED` message goes back to `QUEUED` on the same row, attempts kept, five more allowed; audited `RETRY` without recipient or text. Two users pressing it together queue it once.
- **Reminders screen** (`/messaging/reminders`, `/messaging/reminders/{id}`; `messaging:CREATE` and `customers:VIEW`): filters → preview with reasons → confirm → batch page with each message's state and the skipped customers. A changed filter drops the preview. A selection above 500 customers cannot be queued.
- **Settings → Notifications:** a *Channels* section: e-mail configured / not configured / misconfigured, SMS log-only. No server value is shown.
- **Tabs** between the three pages; the menu item stays hidden until Step 9.

**Defect of 7b found by the E2E test and fixed:** an empty "minimum due" was refused, and an empty "overdue days" sent to the API counted as 0 instead of the setting. Both now mean "not given", with a test.

**Interpretations made while building (reported for review):**
1. A retry is **refused when the customer has opted out** of that channel since the message was queued.
2. A retry of an **e-mail is refused while e-mail is not configured**, because it could only fail again (same reasoning as OD-19).
3. The batch list and batch page need `customers:VIEW` as well as `messaging:CREATE`, like the preview, because they name customers.
4. The CSV leaves out the message text (it holds names and balances); the detail page shows it.

**Tests (no SMS or e-mail leaves the machine):**
- `tests/integration/phase5-messaging-log.test.ts` (8): masking in lists, detail, API and CSV; filters; CSV audit; retry permissions, refusals, parallel retry, audit and delivery afterwards; batch detail.
- `tests/integration/phase5-messaging-events.test.ts`: empty and invalid reminder filters added.
- `tests/e2e/phase5zz-messaging.spec.ts` (7, §9): opt-out on the form; settings; a collection queues SMS and e-mail and the worker logs / sends them; a Sales Manager previews and queues, the opted-out customer is skipped; repeat window; template preview and refusal; Data Entry and SR refused on every page.
- The E2E server has a dummy SMTP host that can never resolve (`smtp.e2e.invalid`), so e-mail is queued; `tests/e2e/run-worker.ts` runs the worker rounds with nodemailer's in-memory transport and refuses a database whose name does not contain `e2e`.
- The endpoint walk (`phase5-salary-endpoint-walk.test.ts`) finds routes by itself, so it now covers the messaging reads too.

**Results (22-12-2026):**
- `tsc --noEmit` and `eslint .` clean; `next build` OK; `npm audit` 0 vulnerabilities.
- vitest **799 / 799** (72 files); E2E **73 / 73**.
- `db:verify` **49 / 49** on the E2E database; `db:check-migrations` 38 in order, existing unchanged.
- The upgrade check of 7a still stands: 7b and 7c add no migration.
