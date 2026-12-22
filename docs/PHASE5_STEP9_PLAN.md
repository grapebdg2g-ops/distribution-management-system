# Phase 5 Step 9 — `db:verify`, parameter-logging warning, dashboard, menus (M10): plan

> **Status:** PLAN, 22-12-2026 ("Approve, plan Step 9"). No code written. Work starts only after the owner accepts the decisions in §7 and authorizes 9a.
>
> **Parent plan:** `docs/PHASE5_PLAN.md` §6 (startup check), §7 (menus, widgets), §10 (new checks), §15 row 9; P5-Q20. Tags: **[P5-Q·]** = owner approved; **[RECOMMENDED]** = a technical way of carrying out an approved item; **[OWNER DECISION OD-·]** = §7.

---

## 1. Scope

1. The `db:verify` checks that §10 of the parent plan lists and that do not exist yet (§3).
2. The parameter-logging warning, at startup and in `db:verify` **[P5-Q20]** (§4).
3. Dashboard: SR/DSR field cash, commission payable, target achievement (§5).
4. `DELIVERED_PHASE = 5`: the menus Staff (Employees, Salary), Reports, SMS & Email appear (§6).

**Out of scope:** the full final regression, upgrade test and security scan of Phase 5 (Step 10); Phase 6 items; any accounting rule, permission or role grant. **No migration is needed.** If one turns out to be, work stops and the owner is asked.

---

## 2. What exists today

| Item | State found |
|---|---|
| `db:verify` | 49 checks. Commission, targets, salary, messaging and write-off / offset **reversals** are covered. **Field collections, SR/DSR deposits, customer assignments and the approval of write-offs and offsets themselves have no check**, although the database guards them when they are written |
| Parameter logging | Described in docs/DATABASE.md §11; nothing warns |
| Startup | No startup hook in the web server; the worker has one place where it starts |
| Dashboard | "SR & DSR Balance" with commission payable exists for `accounting:VIEW`. Target achievement is missing; a Sales Manager (`sr:VIEW` only) sees no SR/DSR figure; an SR sees customers, orders and dues only |
| Menus | The three items are defined and hidden by `DELIVERED_PHASE = 4`; all pages exist |

Two things found on the way need a decision: **OD-32** (a queued message is still sent after the customer opts out) and **OD-33** (the existing "Sales Progress" card compares unlike figures).

---

## 3. New `db:verify` checks (49 → 57)

All read-only, in the same snapshot as the others. Each gets a test that shows it passes on good data and names the document on damaged data.

| # | Check | Parent plan §10 |
|---|---|---|
| V1 | 1250 per SR/DSR = posted field collections − deposits − write-offs − offsets (reversed ones excluded); never below zero | 1, 2 |
| V2 | Field collections: a posted one has one receipt with journal Dr 1250 (its rep) / Cr AR (its customer) for its amount, and its poster is not its enterer; a pending or cancelled one has no receipt; a cancelled one has who, when and why. No other receipt touches 1250 | 2 |
| V3 | Deposits: one journal each, Dr its money account / Cr 1250 (its rep), same date and amount | 2 |
| V4 | Reversals of field collections and deposits: mirror journal and reason. At or below the limit then in force: made by someone other than the original poster. Above it: an approved request for that document, decided by someone other than the requester. The original poster may be that approver (O1) | 5 |
| V5 | Posted write-offs and offsets: approved by a second person; journal Dr 6860 (write-off) or Dr 2300 of the rep (offset) / Cr 1250 of the rep | 2, 5 |
| V6 | Assignments: at most one rep per customer at any time, never the Walk-in Customer; the rep on a posted invoice and on a field collection was the customer's rep when it was posted | 7 |
| V7 | Messages: none sent to a customer who had opted out of that channel before (with OD-32); no value of a configured secret in any stored message or template | 8 |
| V8 | Field cash and assignments are protected by the database: guards, commit checks and no-truncate triggers in place and enabled | — [RECOMMENDED], as for targets, salary and messaging |

Points to know:
- **Permissions at the time** cannot be recomputed: roles change later and their old state is only in the audit log. V4 and V5 check people and approvals; that the person held the permission is enforced by the guard when the row is written. This is a deviation from the wording of §10 point 5.
- **"Within the balance at posting"** (§10 point 2) is enforced by the database at each commit; V1 checks today's balance and V8 that the guard is in place.
- **V6 and older data:** invoices posted before the Phase 5 migration kept the SR/DSR chosen by hand, so they are left out. Times are compared with one minute of tolerance (the invoice's time comes from the application, the assignment's from the database).
- **V7 and secrets:** values are compared inside the process, never sent to PostgreSQL, and never printed; only the message's id is.
- Drafts of V1 and V6 were run read-only on the E2E database (1 field collection, 1 deposit, 5 more posted documents): no difference. That is little data; 9a also runs all checks on the larger data built by `npm run test:scale`.

---

## 4. Parameter-logging warning [P5-Q20]

- Reads **both** `log_parameter_max_length` and `log_parameter_max_length_on_error`; warns separately for each that is not `0`, and for each that cannot be read.
- **Where:** `db:verify` (`WARN` lines; the exit code does not change), the web server's start, the worker's start.
- **Text:** the setting, its value, the expected `0`. Never a parameter, a query or a secret.
- It never stops or delays the start: if the database does not answer within 5 seconds, one line says it could not be verified.
- One function serves all three places, with unit tests for 0, non-zero and unreadable, each setting in turn.

**The owner should know:** PostgreSQL's own default for the first setting is `-1` (log everything), so **a new server shows this warning until it is configured**. With default settings PostgreSQL does not log ordinary statements, so nothing is written yet; it would be as soon as someone turns on statement or slow-query logging. The fix, once per server, as the PostgreSQL superuser, will be in README and docs/DATABASE.md:

```sql
ALTER SYSTEM SET log_parameter_max_length = 0;
ALTER SYSTEM SET log_parameter_max_length_on_error = 0;
SELECT pg_reload_conf();
```

---

## 5. Dashboard

Figures are computed when the page opens, never stored; page and API use the same permission check.

**New card "SR & DSR — this month"**, for `sr:VIEW` (office users):

| Line | Source |
|---|---|
| Field cash not yet deposited | 1250 balance |
| Field collections waiting to be posted | count and amount of pending entries |
| Commission payable | 2300 balance |
| Sales target achieved | the same function as Targets and its report (B8), current month: achieved, target, % |
| Collection target achieved | the same |

- It links to Targets, Field Collections and Commission. Without any target this month it says so instead of showing 0 %.
- The accounting card "Overall Balance" stays as it is.

**SR self-service (M4: "the SR sees their own"):** the own dashboard gains field cash held, commission payable and own target achievement, limited to the own rep in the query itself.

**"Sales Progress" card:** OD-33.

---

## 6. Menus

- `DELIVERED_PHASE = 5`. No permission changes; with the default roles these items appear:

| Menu | Default roles that see it |
|---|---|
| Staff → Employees | Super Admin, Admin, Accountant, Manager |
| Staff → Salary | Super Admin, Admin, Accountant |
| Reports | Super Admin, Admin, Accountant, Manager, Sales Manager |
| SMS & Email | Super Admin, Admin, Manager, Sales Manager |

- SR self-service accounts and Data Entry see none of the three.
- Two existing E2E lines that expect the menus to be hidden change to the new, approved behaviour: the Reports link is now expected. The lines that say Sales Manager, Data Entry and SR see no Salary link stay.
- A new E2E walk clicks every menu item for each default role: no dead link, no "Access denied".
- Showing the menus does not authorize production deployment.

---

## 7. Decisions for the owner

| ID | Question | Options | Recommendation |
|---|---|---|---|
| **OD-32** | **A customer opts out while a message to them is waiting.** Today the opt-out is checked when the message is queued and when a user queues it again, but not when the worker sends it. Normally that is seconds; with retries or a stopped worker it can be hours. P5-Q16 says the opt-out is respected | (a) The worker checks again just before sending; the message becomes **Failed** with the reason "customer opted out" and is not retried. (b) Leave it: an opt-out counts for messages queued afterwards | **(a)** |
| **OD-33** | **The "Sales Progress" card.** When targets exist it compares **all** invoices of the company, returns not deducted, with the sum of the SR/DSR targets. That is not the approved definition (B8), and could differ from the Targets page and the new card | (a) This card always compares with the same days last month, for the whole company; targets appear only in the new card, by B8. (b) Keep the card and show target figures by B8 in it. (c) Leave it as it is | **(a)** — one figure for one thing |
| **OD-34** | **Who sees commission payable and field cash on the new card** | (a) `sr:VIEW`, as on the SR & DSR pages, which already show both. (b) `accounting:VIEW` only | **(a)** — nothing is shown that the user cannot already open |

---

## 8. Sub-steps

| Step | Content |
|---|---|
| **9a** | Checks V1 – V8, parameter-logging warning (three places), OD-32; tests; docs |
| **9b** | Dashboard, OD-33 / OD-34, menus, E2E; docs |

After each: full vitest, E2E, build, `db:verify` on the E2E database, CI, then stop for the owner's review. 9a also runs the scale test. Step 10 is not started without approval.

## 9. Risks

| Risk | Handling |
|---|---|
| A new check reports old but valid data | Phase 3 invoices excluded in V6; run on the E2E and scale databases, and on an upgraded Phase 4 database in Step 10 |
| A check finds a real defect | Work on it stops and the owner is told; no data is changed |
| `db:verify` becomes slow | Measured on the scale data (now 3.0 s for 49 checks) |
| The dashboard becomes slow | The achievement function works rep by rep; measured on the scale data |
