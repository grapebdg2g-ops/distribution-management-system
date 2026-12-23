# Phase 5 Step 9 — `db:verify`, parameter-logging warning, dashboard, menus (M10): plan

> **Status:** APPROVED 22-12-2026 — the owner accepted OD-32 – OD-34 as recommended and authorized 9a ("Accept OD, start 9a"). **9a approved 22-12-2026** (`fd45e65`, `fafd1fd`, §10) together with **OD-35 (a)** and the start of 9b ("Approve 9a, OD-35, 9b"). **OD-35 and 9b implemented 22-12-2026 (`04ad6e1`, `245ff18`, §11) and approved the same day ("Approve 9b, plan Step 10").** Step 9 is complete. Step 10: docs/PHASE5_STEP10_PLAN.md.
>
> **Parent plan:** `docs/PHASE5_PLAN.md` §6 (startup check), §7 (menus, widgets), §10 (new checks), §15 row 9; P5-Q20. Tags: **[P5-Q·]** = owner approved; **[RECOMMENDED]** = a technical way of carrying out an approved item; **[OWNER DECISION OD-·]** = §7.

---

## 1. Scope

1. The `db:verify` checks that §10 of the parent plan lists and that do not exist yet (§3).
2. The parameter-logging warning, at startup and in `db:verify` **[P5-Q20]** (§4).
3. Dashboard: SR/DSR field cash, commission payable, target achievement (§5).
4. `DELIVERED_PHASE = 5`: the menus Staff (Employees, Salary), Reports, SMS & Email appear (§6).

**Out of scope:** the full final regression, upgrade test and security scan of Phase 5 (Step 10); Phase 6 items; any accounting rule, permission or role grant. **No migration is needed.** If one turns out to be, work stops and the owner is asked. *(One was needed for the truncate protection: OD-35, approved; §11.)*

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
| V8 | Field cash and assignments are protected by the database: guards, commit checks and constraints and no-truncate triggers (OD-35) in place and enabled | — [RECOMMENDED], as for targets, salary and messaging |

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

---

## 10. Implementation record — 9a (22-12-2026)

**1. `db:verify`: 57 checks** (V1 – V8 of §3). `tests/integration/phase5-verify-field-cash.test.ts` (13) runs every path (posted, reversed directly and by request incl. O1, cancelled, deposited, written off, offset), then damages one row at a time with the triggers off and expects the document to be named. Some damage is refused even then, by constraints; V8 checks those constraints too.
- The approval limit is the one in force when the reversal was made, as in the older checks. A request below the limit is **not** reported (§10 point 5 of the parent plan said it would be): the limit may have been raised while the request waited, and a second approval is never a weaker control.

**2. Parameter-logging warning** (P5-Q20): `src/lib/parameter-logging.ts` (text), `src/server/parameter-logging.ts` (startup), called by `src/instrumentation.ts` (web server) and the worker, and `WARN` lines in `db:verify`. Seen in all three in the built application. Instructions: README and docs/DATABASE.md §11.

**3. OD-32:** the worker looks at the customer's opt-out right before sending. The message becomes Failed, "Not sent: the customer has opted out of this channel", without a retry; audited like every final failure. *Queue again* already refused it.

**4. Defect found and fixed — timestamps on a server not set to UTC.** docs/DATABASE.md promises UTC, but triggers stamp some times (posting, reversal, journal entry) with the database's clock in the **server's** time zone. On a PostgreSQL server set to Asia/Dhaka they would have been six hours ahead of the others. All test databases use UTC, so it never showed. Every connection of the application now asks for UTC itself. No migration; no stored time changes. A test sets a database to Asia/Dhaka and fails without the fix.

**5. OD-35 [OWNER DECISION] — (a) approved 22-12-2026, carried out in §11.** The parent plan (§12, "Last" migration; §19) promised the `dms_no_truncate` trigger for every protected table. **Six tables of Step 3 and 3R still lack it:** `field_collections`, `sr_deposits`, `sr_write_offs`, `commission_offsets`, `sr_adjustment_reversals`, `customer_rep_assignments`. Tried on a scratch copy and rolled back: `TRUNCATE` empties `field_collections` or `sr_deposits`, although deleting a row is refused. No application code does this; it needs direct database access. The plan of Step 9 wrongly assumed the triggers were there.
- (a) **One forward-only migration that adds this trigger to the six tables**, and V8 checks it. No data or rule changes. **[RECOMMENDED]**
- (b) Leave it to Phase 6, with the separate database roles.

**Results (22-12-2026):**
- `tsc --noEmit` and `eslint .` clean; `next build` OK; `npm audit` 0.
- vitest **869 / 869** (81 files); E2E **78 / 78**; scale test **53 / 53**; `db:verify` **57 / 57** on the E2E and scale databases (2.2 s on the latter).

---

## 11. Implementation record — OD-35 and 9b (22-12-2026)

**1. OD-35:** forward-only migration `20261222000400_phase5_no_truncate`: the trigger `dms_no_truncate` on the six tables, nothing else. V8 requires all six. Tests: TRUNCATE, also with CASCADE, is refused on each table, and V8 names the table when its trigger is off.

**2. "SR & DSR — this month" (OD-34)** for `sr:VIEW`, on the page and in the API (`srMonth`): field cash not yet deposited, field collections waiting to be posted, commission payable, sales and collection target achieved, with links to Targets, Field collections and Commission. It is one wide band instead of a small card, because it holds five figures.
- **Interpretation, for the owner's review:** the percentage covers **only the SR / DSRs that have a target this month**, achievement and target alike; the band says how many have none. The achieved amount can therefore be lower than the total row of the Targets page, which adds everyone and for that reason shows no percentage. Without any target the band says "No target set"; a zero target shows "—" (T10).
- Waiting field collections are all pending entries, whatever their date; balances are as of now.

**3. SR self-service (M4):** own field cash, commission payable and target achievement; each query is limited to the own SR / DSR. A linked login whose role has no `sr:VIEW` does not get them, as it cannot open those pages.

**4. "Sales Progress" (OD-33):** always against the same days last month, whole company; the target is gone from the page and the API. The bar still ends at 100 %, but the figure now shows the real percentage (it stopped at 100 % before).

**5. Menus:** `DELIVERED_PHASE = 5`; no permission changed. An integration test fixes the table of §6 for the seven default roles. E2E N1 clicks every menu item as Super Admin, Admin, Accountant, Manager, Sales Manager, Data Entry and an SR self-service login: every page opens, with no refused request and no script error. Three E2E expectations that the menus are hidden changed to the approved behaviour (§6 named two; the third is the sidebar's "Phase 5" line); those for Salary, Data Entry and the SR stay or are stricter.
- A custom role with `salary:VIEW` but without `staff:VIEW` does not see the Salary item, because it sits under Staff (OD-14); no default role is like that.

**Results (22-12-2026):**
- `tsc --noEmit` and `eslint .` clean; `next build` OK; `npm audit` 0; 40 migrations in order.
- vitest **881 / 881** (82 files); E2E **86 / 86**; scale test **53 / 53** (dashboard at most 124 ms, faster than the 60 slowest answers, on two years of data); `db:verify` **57 / 57**.
