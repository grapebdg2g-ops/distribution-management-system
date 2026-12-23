# DMS — Phase 5 Plan (Final, corr. 1) — implementation authorized

> **Status:** FINAL, corr. 1 (17-12-2026). All owner decisions P5-Q1 – P5-Q21, B1 – B8, C1 – C3, D1 – D3, E1 – E2 and F1 are **DECIDED** (§1); observation O1 is **CONFIRMED — NO CHANGE REQUIRED** (§17). The owner gave the separate, explicit **Phase 5 implementation authorization on 17-12-2026** (branch `phase-5` from `main` @ `712fded`, one draft PR, owner review after every step, no merge, no Phase 6, no production deployment, no SMS provider). The SMS provider is not approved: log-only driver in every environment, production included (P5-Q15 / §1.4).
> File: approved as `PHASE5_PLAN_FINAL.md` (Final, corr. 1); added to the repository unchanged except this header, in implementation Step 0. **As built: §21** (22-12-2026).
>
> Baseline: `main` @ `712fded` (Phase 4 merged; 23 migrations; `db:verify` 27 checks; 476 unit + integration and 42 E2E tests).

---

## 0. Sources

| Source | What it fixes for Phase 5 |
|---|---|
| Owner's phase list (PHASE1_PLAN §2) | "**5** · SR/DSR, commissions, SMS/email, reports & exports. **6** · Testing hardening, performance, backup/restore drills, deployment." |
| Phase 1 decision 9 / 10 | Posted transactions are never deleted (reversal only). Commission on **net collected sales**, rates configurable, reports per SR/DSR. |
| Phase 3 Q2 | Deferred to Phase 5: commission, targets, SR receivables, field cash, customer assignments, supervisor hierarchy, the rest of the SR/DSR module. |
| Phase 4 D7, D10, D17, D18 | Reversal threshold policy; 1250 / 2300 not through vouchers; XLSX, server-side PDF, Reports menu; attachments "5/6" (now Phase 6, P5-Q12). |
| Phase 4 final review | Open security limits (table-owner role, holder of key + login, parameter logging, CSP / HSTS); database-role change in Phase 6. |
| Owner decisions P5-Q1 – P5-Q21, B1 – B8, C1 – C3 and D1 – D3, E1 – E2, F1 (17-12-2026) | §1 of this plan; revision log §1.5. |

**Already in the schema since Phase 1 (unused):** `employees`, `sales_representatives.supervisorId` / `area`, `rep_customer_assignments`, `sales_targets`, `commission_rules`, `commissions`, `message_templates`, `sms_logs`; accounts 1250 SR/DSR Receivable, 2300 Commission Payable, 6800 Commission Expense, 6100 Salaries & Wages; permission modules `sr`, `staff`, `reports`, `messaging`; hidden menus Staff, Reports, SMS & Email. Phase 5 builds on them; anything missing is added by **new forward-only migrations** (the 23 existing migrations are never touched).

**Standing rules (unchanged):** BDT ৳, English, DD-MM-YYYY, Asia/Dhaka, single warehouse; double entry; perpetual WAC; no floats for money; no stored balances; no deletion or editing of posted data; maker ≠ checker; period lock on every posting path; RBAC in UI **and** API; approvals and audit only through the application's write key; purple / white UI; every button works; no TODOs; no fake production data; public repository; no secrets in the repository; earlier decisions D1–D20, M1–M7, C1–C6 (Phase 4) and Phase 1–3 decisions unchanged. *(Note: "C1–C3" in §1.3 "D1–D3" in §1.4 and "E1–E2" and "F1" in §1.4a are Phase 5 owner decisions, not the Phase 4 C- and D-decisions; Phase 4 decisions are cited as "Phase 4 D7" etc.)*

---

## 1. Owner decisions (17-12-2026)

### 1.1 Scope and policy (P5-Q1 – Q21)

| # | Decision |
|---|---|
| P5-Q1 | Scope: **M1–M7 and M10** in Phase 5. **M8:** the current credit-limit rule stays unchanged. **M9 (attachments):** moved to Phase 6. All P1 and P2 modules are in scope. |
| P5-Q2 | Hierarchy: DSR → SR (DSRs under an SR). One supervisor level only. Any change later needs separate approval. |
| P5-Q3 | Managed **Area list**: Admin / authorised users create, edit, activate / deactivate areas; duplicate area names refused. |
| P5-Q4 | One **active rep per customer** at a time (an SR **or** a DSR, see B5). Reassignment needs `sr:EDIT` and a mandatory **reason**; assignment history kept. Invoices and collections take the assigned rep automatically (for invoices: at posting, see B6). |
| P5-Q5 | SR self-service: an SR logs in with their own account, sees only their **assigned customers** and related data, may **create orders** for their customers and **enter field collections**. An SR never posts or approves anything; an authorised office user verifies and posts. Data scoping in **UI and API**. |
| P5-Q6 | Commission: basis `NET_COLLECTED_SALES`; earned by the **invoice's assigned rep** (SR or DSR, B5; stamped at posting, B6), even when another rep collected; **no supervisor override**; **monthly**; rate per SR, with a default rate per rep type; **no overlapping rules** for one effective period; **posted statements never change**; later returns / reversals appear as a **clawback** in the next period. |
| P5-Q7 | A cash shortage stays **outstanding on SR Receivable**; a write-off needs **second-person approval**; **commission may be offset** against SR Receivable with second-person approval; every shortage, recovery and offset is a **separate ledger transaction**; nothing posted is edited or deleted. |
| P5-Q8 | Commission statement: **always** independent second-person approval. Salary sheet: **always** independent second-person approval. SR deposit reversal: **Phase 4 D7** threshold and reason policy (approver permission: C3). Maker never approves own request. Maker-checker enforced in **database and application**. |
| P5-Q9 | **D10 unchanged**: 1250 and 2300 never through ordinary vouchers; only the approved dedicated SR and commission documents post to them. |
| P5-Q10 | **Monthly** targets; **sales and collection targets separate**; **amount** only (no product / quantity targets); achievement from **posted** sales and collections; a past period's target is frozen once that period's commission statement is posted. |
| P5-Q11 | Reports list of the draft kept (sales, collections, receivables and ageing, profit, stock, purchases, supplier dues and ageing, SR/DSR receivable, commission statements, target achievement, SMS / e-mail delivery log). Phase 3 registers and Phase 4 statements **stay in their menus** and are **linked from Reports**. **One report service**; no duplicate calculation logic. |
| P5-Q12 | Attachments in **Phase 6**; no file upload or attachment management in Phase 5; attachment storage designed with the Phase 6 backup / restore work. |
| P5-Q13 | XLSX / PDF: **audit candidate libraries first** (`npm audit`, licence, install scripts, dependencies); a safe, maintained library may be used; no unnecessarily large dependency; PDFs must show **Bangla** customer / product names (Bangla-capable font); if no library is safe, propose an alternative and get approval. |
| P5-Q14 | Phase 3 credit-limit policy unchanged; no new override rule in Phase 5; any change needs separate approval. |
| P5-Q15 | **SMTP e-mail in Phase 5.** SMS: adapter architecture; **log-only driver** in development and CI; no test sends a real SMS or e-mail; credentials only in environment variables. **No SMS provider approved** (confirmed 17-12-2026): the **log-only driver** is used in development, testing, CI **and production** until a provider is explicitly approved; no real provider is selected, integrated or activated in Phase 5. |
| P5-Q16 | Events: (1) **Low-stock alert → staff**; (2) **Payment received → customer**; (3) **Due reminder → manual bulk SMS / e-mail**. Customer-level **SMS opt-out and e-mail opt-out**, respected per channel. **Not** in Phase 5: invoice-posted and commission-statement notifications. Duplicate messages prevented; message log and delivery status kept. |
| P5-Q17 | Separate **background worker**, `npm run worker`; idempotent; retry with back-off; business postings never fail because the worker is down; the worker's database access and `DMS_DB_WRITE_KEY` handled securely. |
| P5-Q18 | Employee profile; **no NID stored**; salary sheet with gross salary, allowances and deductions; independent second-person approval; payment through double entry. **Not** in Phase 5: employee advances / recovery, attendance, tax, provident fund. |
| P5-Q19 | Salary information visible **only to Admin and Accountant** (Super Admin's existing authority unchanged); maker-checker on salary approval; no other role gets salary permission; **Phase 1–4 existing permissions unchanged**; every new permission enforced in backend and API. |
| P5-Q20 | Production PostgreSQL must keep query-parameter logging off; warn at **startup or in `db:verify`** when `log_parameter_max_length` ≠ 0, without revealing any secret; documented in the production security notes. |
| P5-Q21 | Step-by-step implementation; each step's code, tests, migration and docs ready for review; **one draft PR**; **owner review after every step**; **no next step without green CI**; no direct commit / push to `main`; no merge without separate permission; Phase 6 needs separate approval. |

### 1.2 Follow-up decisions (B1 – B8, 17-12-2026)

| # | Decision |
|---|---|
| B1 | Areas are managed with **`sr:EDIT`**. |
| B2 | A separate **`salary`** permission is created, granted only to **Admin and Accountant**; Super Admin's existing administrative authority unchanged. |
| B3 | Commission statement, shortage write-off and commission offset approval need **both `sr:APPROVE` and `accounting:APPROVE`** (Admin, Accountant). The **Sales Representative** may only **enter field collections for their own assigned customers**; never post or approve. New permissions are **added by the seed**; existing grants are never changed. |
| B4 | Net salary = gross salary + allowances − deductions (deductions reduce pay). Journal: **`Dr 6100 Salaries & Wages (net) / Cr Salaries Payable (net)`**. The existing `employees.nid` column stays but is **not used**. |
| B5 | A customer has **one active rep**, who may be an **SR or a DSR**; commission goes to the **assigned rep**. |
| B6 | When an invoice is **posted**, the customer's **current assigned rep** is attached automatically; **no manual override**. |
| B7 | New expense account **`SR/DSR Cash Shortage Write-off`** under the 6000 group. |
| B8 | **Sales achievement** = invoices posted in the month − sales returns posted in the month. **Collection achievement** = posted collections allocated in the month to the **assigned rep's invoices**. |

### 1.3 Follow-up decisions (C1 – C3, 17-12-2026)

| # | Decision |
|---|---|
| C1 | **Collection rep.** At collection **posting**, the customer's **current active assigned rep** is attached automatically; **no manual override**. The SR Receivable is **debited to the collection's rep**. Invoice commission still goes to the rep **stamped on the invoice at its posting** (B6). A customer reassignment never changes an old invoice's rep or commission. When one collection is allocated to several invoices, each invoice's share counts for **that invoice's own rep**. Collection rep and invoice rep may differ. Enforced in **UI, API, database and accounting posting**. |
| C2 | **Field collection entry.** The Sales Representative enters field collections for **own assigned customers**; **Admin and Accountant** may enter them from the office with the **same entry permission**. Entry and posting are separate duties: the **entry creator may not post** that collection; posting needs **`sr:POST`**. Maker-checker in **application and database**. The new permission is **added by the seed**; Phase 1–4 grants unchanged. |
| C3 | **SR deposit reversal.** Needs **both `sr:APPROVE` and `accounting:APPROVE`**. Up to ৳50,000: approval with a **mandatory reason**. Above ৳50,000: **independent second-person approval** mandatory. The maker never approves own reversal. Same rule in **database and application**. |

### 1.4 Final accounting decisions (D1 – D3, 17-12-2026) — DECIDED

| # | Decision |
|---|---|
| D1 — DECIDED | **Collection entry vs customer reassignment (option A).** At field-collection **entry**, the customer's assigned rep at that moment is **recorded on the entry**. Before posting, the system verifies that the customer is **still assigned to that same rep**; if not, **posting is blocked**. The pending entry must then be **cancelled with a mandatory reason**, and a **new entry** is created under the current assignment. The collection is never silently transferred, and another rep's SR Receivable is never debited. Full audit history kept. Purpose: SR Receivable always reflects the rep who **physically holds the cash**. |
| D2 — DECIDED | **Deposit reversal (option A, Phase 4 D7 model).** Up to and including ৳50,000: an entitled user may reverse **directly** with a **mandatory reason**; the user who **posted the original deposit** may not reverse it. Above ৳50,000: a **reversal request** plus **independent second-person approval**; the maker never approves own request. Entitled = holds **both `sr:APPROVE` and `accounting:APPROVE`** (C3). Enforced in application **and** database; Phase 4 D7 controls are neither weakened nor contradicted. |
| D3 — DECIDED | **Office collections (option A).** At posting of an office (Phase 3) collection, the customer's **current active rep** is recorded **for reports and traceability only**. The Phase 3 journal is unchanged: `Dr money account / Cr 1200 AR`; **no 1250** debit. Commission and sales / collection achievement keep following the invoice-rep and allocation rules (B6, B8, C1). Existing Phase 3 accounting behaviour is unchanged. |
| SMS — DECIDED | **No SMS provider approved.** Adapter architecture kept; **log-only driver** in development, testing, CI and production until a provider is explicitly approved; no real provider selected, integrated or activated; provider credentials in environment variables only. |

### 1.4a Final open decisions (E1 – E2, F1, 17-12-2026) — DECIDED

| # | Decision |
|---|---|
| E1 — DECIDED | **Posted field collection reversal (option A).** Needs **both `sr:APPROVE` and `accounting:APPROVE`** and a **mandatory reason**; follows the **same configurable threshold model** as Phase 4 D7 and D2 (≤ threshold direct; > threshold request + independent second-person approval; maker never approves own request). Refused if it would make the rep's **SR Receivable negative**; if the rep has already deposited the cash, the necessary **deposit reversal must be completed first**. Posted collection data never edited or deleted. Enforced in application services **and** database; complete audit history. |
| E2 — DECIDED | **Pending field collection cancellation (option A).** The **entry creator** may cancel their own pending entry; a **Sales Representative only their own entries**; **any `sr:POST` user** may cancel any pending entry. **Mandatory reason**; who, when and why recorded. A cancelled entry can **never be posted or restored** to pending. A **posted** entry can never be cancelled — only reversed under E1. |
| F1 — DECIDED (17-12-2026) | **Direct reversal of a posted field collection (option A).** The user who **originally posted** a field collection must **not directly reverse** that same collection. At or below the configured `posting.journalApprovalThreshold`, direct reversal is allowed only to an entitled user who holds **both `sr:APPROVE` and `accounting:APPROVE`**, is **not the original field-collection poster**, and gives a **mandatory reason**. Strictly above the threshold the E1 process is unchanged: reversal request, independent second-person approval, requester ≠ approver, approver holds both permissions. F1 decides only who may perform a **direct** reversal; it adds **no** restriction on who may submit an above-threshold request. All other E1 requirements stay (never below zero, deposit reversal first, Phase 4 D7 threshold setting and D8 date rule, posted data never edited or deleted, application **and** database enforcement, complete audit). |

### 1.4b Implementation-time decision (Step 1 review, 17-12-2026) — DECIDED

| # | Decision |
|---|---|
| S1 — DECIDED (owner, Step 1 review) | **Salary accounts (option B).** The existing **2400 Salaries Payable** stays completely unchanged (system status, postings, balance); nothing is transferred or reclassified. A new **2410 Salaries Payable (Payroll)** is created for salary documents only. The existing **6100 Salaries & Wages** becomes a system account with its system key (code, name and balance unchanged). Salary journal: **`Dr 6100 Salaries & Wages / Cr 2410 Salaries Payable (Payroll)`**, with the **employee on every journal line**. Ordinary vouchers, expenses and income may not post to 2410. Implemented in **Step 6** (salary module). Where this plan says "Salaries Payable" for salary documents, it means 2410. |

### 1.4c Step 3 review decision (17-12-2026) — DECIDED

| # | Decision |
|---|---|
| R1 — DECIDED (owner, Step 3 review on `6a82bc7`) | **Reversal of posted shortage write-offs and commission offsets.** (1) A posted write-off or commission offset is **never edited or deleted**. (2) A posted document is reversible **only through a separate compensating reversal document**. (3) Reversal needs a **mandatory reason** and **both `sr:APPROVE` and `accounting:APPROVE`**. (4) The configured **`posting.journalApprovalThreshold`** decides direct reversal (≤) versus an approval request (strictly >). (5) The **original poster cannot directly reverse** their own document. (6) For approval requests **requester ≠ approver**; **O1 is preserved** (the original poster may approve another user's request when holding both permissions). (7) **Every reversal attempt and outcome** is recorded in the audit log. (8) The **original document and its posting date are preserved**; the reversal creates a **separate accounting entry**. Step 3 interpretations 1–4 and 6–9 approved as reported; interpretation 5 is replaced by R1. Implementation impact and the points awaiting the owner: §18. |

### 1.5 Revision log

| Rev. | Date | Change |
|---|---|---|
| 1 | 17-12-2026 | First draft from repository and documentation review |
| 2 | 17-12-2026 | Owner decisions P5-Q1 – Q21; follow-up questions B1 – B8 |
| 3 | 17-12-2026 | B1 – B8 recorded; questions C1 – C3 |
| 4 | 17-12-2026 | C1 – C3 recorded; worked example §4.1; accounting questions D1 – D3 |
| 5 | 17-12-2026 | D1 – D3 and the SMS decision recorded as DECIDED; obsolete alternatives removed; database, service / API, audit, accounting, permission and test sections aligned; deposit-reversal threshold tied to the Phase 4 setting (§17 note); remaining points E1, E2 |
| 6 | 17-12-2026 | E1 – E2 recorded as DECIDED; obsolete alternatives removed; M2, database, API, permissions, accounting, audit, `db:verify`, tests, risks and acceptance aligned; confirmation point F1 |
| 7 | 17-12-2026 | F1 recorded as DECIDED; F1 open-question marker removed; M2, database guards, API / service authorisation, permission matrix, security and audit, `db:verify`, integration and E2E tests, risks, acceptance and Step 3 aligned; deposit-reversal wording tied to the configured threshold; full-plan consistency review (observation O1) |
| Final | 17-12-2026 | Finalised from Draft rev. 7 without changing any decision: O1 recorded as **CONFIRMED — NO CHANGE REQUIRED** (owner, 17-12-2026); all wording suggesting a pending owner decision removed; title set to "Phase 5 Final Plan — Awaiting Separate Implementation Authorization"; full consistency review |
| Final, corr. 1 | 17-12-2026 | Two technical consistency corrections, no decision changed: (1) `db:verify` check 5 now fully reconciles field-collection reversals with SR deposit reversals (direct: both permissions, reverser ≠ original poster; above threshold: approved request, requester ≠ approver, approver holds both permissions; O1 preserved), check 2 points to it; (2) P5-Q20 parameter-logging verification explicitly covers both `log_parameter_max_length` and `log_parameter_max_length_on_error` (§6, §9, §10, §11, §13, §16) |
| Final, corr. 1 + S1 | 17-12-2026 | Owner decision S1 recorded at the Step 1 review (salary accounts, option B: 2400 unchanged, new 2410 for salary documents, 6100 system account; implemented in Step 6). No other decision changed |
| Final, corr. 1 + S1 + R1 + §18 + §19 approved, Step 4 built, G2 corrected | 17-12-2026 | G2 formula corrected by the owner to max(0, min(A − F, N − C)), F = cash refunds only (§19); no other decision changed |
| Final, corr. 1 + S1 + R1 + §18 + §19 approved, Step 4 built | 17-12-2026 | Step 4 implemented as approved; as-built notes and implementation interpretations recorded in §19.1 for the owner's review. No decision changed |
| Final, corr. 1 + S1 + R1 + §18 + §19 approved | 17-12-2026 | G1–G9 approved as recommended with the owner's clarifications (§19); M3 aligned; no implementation conflict; no earlier decision changed |
| Final, corr. 1 + S1 + R1 + §18 + §19 | 17-12-2026 | Step 4 authorized (owner, on `88acf80`); implementation points G1–G9 awaiting the owner (§19). No decision changed |
| Final, corr. 1 + S1 + R1 + §18 | 17-12-2026 | §18.3 points 1–5 approved as proposed (owner); Step 3R authorized and implemented; Phase 2–3 raw-reversal gap added to the Phase 6 open items (§9.2). No other decision changed |
| Final, corr. 1 + S1 + R1 | 17-12-2026 | Owner decision R1 recorded at the Step 3 review (reversal of posted write-offs and commission offsets); M2, §15 (new Step 3R before Step 4) and §17 aligned; impact assessment and implementation points awaiting the owner in §18. No other decision changed |

---

## 2. Objectives

1. A complete, controlled SR/DSR workflow: areas, hierarchy, customer assignment, self-service ordering and field collection, cash deposit and settlement — every taka traceable in the ledger.
2. Commission calculated, approved, posted and paid exactly as decision 10 and P5-Q6 say, from posted data only.
3. Monthly sales and collection targets and performance.
4. Staff profiles and salary postings through the double-entry engine, visible only to Admin and Accountant.
5. SMTP e-mail and an SMS adapter (log-only until a provider is approved) for three events, with opt-out, deduplication and a delivery log, sent by a separate worker.
6. A Reports menu with the approved reports, exportable to XLSX and server-side PDF (Bangla-capable).
7. Every Phase 1–4 control intact; database protection, write-key attestation and `db:verify` extended to every new table.

---

## 3. Scope and priority

| # | Module | Priority | Status |
|---|---|---|---|
| M1 | SR/DSR management: areas, hierarchy, assignments, SR self-service | P1 | In scope (P5-Q2 – Q5) |
| M2 | SR Receivable: field collections, deposits, shortages, write-off, offset | P1 | In scope (P5-Q7 – Q9) |
| M3 | Commission: rules, monthly statements, approval, posting, payment, clawback | P1 | In scope (P5-Q6, Q8) |
| M4 | Monthly sales and collection targets; performance | P2 | In scope (P5-Q10) |
| M5 | Reports menu, reports, XLSX, server-side PDF | P1 | In scope (P5-Q11, Q13) |
| M6 | SMTP e-mail, SMS adapter (log-only), templates, outbox, worker, three events | P1 | In scope (P5-Q15 – Q17); no SMS provider approved — log-only driver |
| M7 | Staff profiles and salary sheets / payment | P2 | In scope (P5-Q18, Q19) |
| M8 | Credit-limit override rule changes | — | **Not in Phase 5**: current rule unchanged (P5-Q1, Q14) |
| M9 | Attachments | — | **Phase 6** (P5-Q1, Q12) |
| M10 | Phase 5 integrity: DB guards, `db:verify`, write key, security regression, parameter-logging warning | P1 | In scope (P5-Q20) |

**Not in Phase 5:** attachments / file upload; credit-limit rule changes; invoice-posted and commission-posted notifications; product / quantity targets; multi-level supervisors; supervisor override commission; employee advances, attendance, tax, provident fund; NID; a real SMS provider integration until approved; VAT return reports, multi-warehouse, multi-currency, bank reconciliation, FY snapshots, stock-count workflow changes; database-role separation, CSP, HSTS, performance tuning, backup drills, deployment (Phase 6).

---

## 4. Functional requirements

### M1 — SR/DSR management (P1)
- **Areas (P5-Q3):** list with name (unique, case- and space-insensitive), optional description, active / inactive. Create / edit / activate / deactivate with **`sr:EDIT`** (B1). An inactive area cannot be given to a new rep or customer; history keeps it. Areas are never deleted once used.
- **Rep profile:** the Phase 3 list (name, type, mobile, active) plus area, supervisor, linked employee (M7) and optional linked user account.
- **Hierarchy (P5-Q2):** a DSR may have one supervisor, which must be an active **SR**; an SR has no supervisor; no deeper levels; no cycles (enforced in service and database). Deactivating a rep is refused while it has an open SR Receivable balance, unpaid commission, active customer assignments or active DSRs.
- **Customer assignment (P5-Q4, B5):** exactly **one active rep per customer** — an active SR **or** an active DSR (database unique rule). Reassigning ends the old assignment (end date, who, reason) and starts a new one; history never deleted; `sr:EDIT` and a non-empty reason required. The Walk-in Customer is never assigned. A customer may have no rep (then documents carry none and no commission arises).
- **Automatic rep on documents (P5-Q4, B6):** an **invoice** receives the customer's **current assigned rep at posting** and keeps it for good (a later reassignment never changes posted invoices); **no manual override** in UI or API, and the database refuses a posted invoice whose rep differs from the customer's active assignment at that moment. Orders show the assigned rep for information. **Collections (C1, D1, D3):** the same rule — the customer's current active rep at collection posting, attached automatically, no override, never changed by a later reassignment. For field collections it must also equal the rep recorded at entry (D1); for office collections it is recorded for reports only (D3).
- **SR self-service (P5-Q5):** a user linked to a rep sees only customers assigned to that rep and their orders, invoices, collections, dues, the rep's own SR Receivable statement, commission statements and targets. The rep may create orders for those customers (existing `orders` grants of the Sales Representative role) and **enter field collections for their own assigned customers only** (new field-collection entry permission, B3), saved as **pending**, never posted. The rep cannot post, approve, reverse, or see other reps' data. Scoping is applied in the service layer, so every page **and** API is scoped; tests prove a rep cannot read or write another rep's data by id, list filter or export.
- **Rep statement:** SR Receivable and Commission Payable ledgers per rep, from journal lines only.

### M2 — SR Receivable, field cash and settlement (P1)
- **Field collection entry (B3, C2, D1):** entered as **pending** with the new field-collection entry permission — by the Sales Representative for their **own assigned customers** only, or by **Admin / Accountant** from the office. The customer's **assigned rep at entry** is recorded on the entry automatically (not editable; for a Sales Representative it is always themselves). A customer without an active rep cannot have a field collection entered. A pending entry has no journal and no allocation effect.
- **Field collection posting (C1, C2):** posted by a **different user** holding **`sr:POST`** (the entry creator can never post it; enforced in service **and** database). At posting the customer's **current active rep** is attached (no override in UI or API) and must **equal the rep recorded at entry** (D1); the database refuses a posted collection whose rep differs from either the entry rep or the customer's active assignment at that moment (assignment row locked during posting, so a concurrent reassignment cannot slip in). Journal: `Dr 1250 SR/DSR Receivable (collection's rep) / Cr 1200 AR (customer)`. Customer money receipt as today.
- **Reassigned before posting (D1):** posting is **blocked** with a clear message (entry rep, current rep, reassignment date). The pending entry must be **cancelled with a mandatory reason** (status `CANCELLED`, who, when, reason; never deleted, never edited back to pending) and a **new entry** is created under the current assignment. The collection is never transferred, and no other rep's SR Receivable is debited. Cancellation follows **E2**.
- **Cancellation of a pending entry (E2):** by the **entry creator** (a Sales Representative only their own entries — still visible to them for cancellation after a reassignment) or by **any `sr:POST` user**; **mandatory reason**; who, when and why recorded and audited. `CANCELLED` is final: never posted, never restored to `PENDING`. A posted entry cannot be cancelled; only reversed (E1).
- **Reversal of a posted field collection (E1):** journal `Dr 1200 AR (customer) / Cr 1250 SR/DSR Receivable (collection's rep)` (mirror of the posting). Requires **`sr:APPROVE` and `accounting:APPROVE`** and a **mandatory reason**; threshold model as D7 / D2 (setting `posting.journalApprovalThreshold`, strictly above; ≤ direct, > request + independent approval, maker ≠ checker; Phase 4 D8 date rule). **Refused** if the rep's SR Receivable would become negative (rep balance row locked); when the rep has already deposited the cash, the deposit reversal (D2) must post first. Existing Phase 3 collection-reversal guards also apply (allocations removed only by the reversal; refused while refunds on its invoices would exceed what is still collected). The collection becomes `REVERSED`; its data is never edited or deleted. Commission effects appear as clawback (M3).
  - **Who may reverse (E1, F1):** **≤ threshold (direct):** a user holding `sr:APPROVE` **and** `accounting:APPROVE`, who is **not the user who posted that collection**, with a mandatory reason. **> threshold (request):** a reversal request (submitted through the same route and permissions as today's plan, no extra restriction on the requester — F1), then approval by a **different** user holding both permissions (requester ≠ approver); the reversal posts in the approval transaction. Boundary: amount = the reversal journal's total debits; **≤ setting** is direct, **strictly > setting** needs a request (Phase 4 R12). The original-poster rule is checked in the service **and** by a database guard on the reversal (not only through `dms_may_decide`, because a direct reversal is not an approval).
- **Allocation (C1):** allocation to invoices follows the Phase 3 rules. Each allocated amount counts, for commission and collection achievement, for the **rep stamped on that invoice** (B6), not for the collection's rep. One collection may therefore feed several reps' statements; the SR Receivable debit stays with the collection's rep. Worked example: §4.1.
- **Office collections (D3):** Phase 3 collections (`sales:POST` to post, `sales:APPROVE` to reverse) keep their journal `Dr money account / Cr 1200 AR` and every Phase 3 rule unchanged. New: the customer's current active rep (or none) is recorded at posting, **for reports and traceability only** — it never touches 1250, commission or achievement, which follow the invoice's rep through allocations (B6, B8, C1).
- **Deposit:** the rep hands cash in: `Dr Cash / Bank / Mobile / Cr 1250 (rep)`; numbered document (e.g. `SRD-`); never above the rep's open balance at posting (row lock); posted by `sr:POST`.
- **Deposit reversal (P5-Q8, C3, D2):** journal `Dr 1250 (rep) / Cr money account` (mirror of the deposit), period lock applies. Reverser / approver must hold **`sr:APPROVE` and `accounting:APPROVE`** with a **mandatory reason**; the maker never approves own request (service **and** database, `canDecide` ↔ `dms_may_decide`). C3 / D2 name ৳50,000, applied through the configured threshold below. Model (D2, Phase 4 D7): **≤ threshold** — direct reversal by an entitled user with a mandatory reason; that user may **not** be the user who posted the original deposit. **> threshold** — reversal request, then independent approval by a different entitled user; posting happens in the approval transaction. Threshold, "strictly above" and the reversal date follow Phase 4 (setting `posting.journalApprovalThreshold`, default ৳50,000; Phase 4 C2, R12, D8; see §17 note). Overdraw policy applies to the money-account credit; double reversal refused.
- **Shortage (P5-Q7):** a shortfall simply stays on the rep's SR Receivable. **Write-off** is a separate document needing independent second-person approval by a user holding `sr:APPROVE` **and** `accounting:APPROVE` (B3): `Dr SR/DSR Cash Shortage Write-off (6000 group, B7) / Cr 1250 SR/DSR Receivable (rep)`. **Recovery** is a deposit (cash) or an offset.
- **Commission offset (P5-Q7, B3):** a separate document with independent second-person approval (`sr:APPROVE` **and** `accounting:APPROVE`): `Dr 2300 Commission Payable (rep) / Cr 1250 SR/DSR Receivable (rep)`, never above either balance.
- **Reversal of a posted write-off or commission offset (R1):** only through a **separate compensating reversal document**; the original document, its journal lines and its posting date are kept unchanged. Journal: the mirror of the original (write-off: `Dr 1250 SR/DSR Receivable (rep) / Cr 6860`; offset: `Dr 1250 (rep) / Cr 2300 Commission Payable (rep)`), source `REVERSAL` linked to the original entry. **Mandatory reason**; **`sr:APPROVE` and `accounting:APPROVE`**; threshold model as E1 / D2 (setting `posting.journalApprovalThreshold`, ≤ direct, strictly > request + independent approval, requester ≠ approver, O1 preserved); the **original poster** (the user whose approval posted it) **cannot reverse it directly**; reversed at most once; every attempt and outcome audited; application **and** database enforcement. Open implementation points: §18.
- Every shortage write-off, recovery and offset is its own posted transaction; nothing posted is edited or deleted; corrections by reversal.
- **D10 (P5-Q9):** vouchers still refuse 1250 and 2300; only these documents and M3 post to them (engine **and** database).

### M3 — Commission (P1)
- **Rules:** rate (percent, 4 decimals) per SR, or a default per rep type, with effective-from / effective-to dates. Overlapping rules for the same rep (or the same type default) refused by the database. A rule already used by a posted statement is never edited; it is ended and a new one added. The per-rep rule wins over the type default.
- **Statement (monthly, P5-Q6, B5, B6):** for each rep (SR or DSR) and month: lines = posted collections **allocated in the month** to posted invoices whose **rep (stamped at posting)** is this rep, whoever collected and whatever the collection's rep (C1), less refunds / AR credits from sales returns **posted in the month** on those invoices, net of discounts (invoice net values); base × rate = amount. Each line shows the invoice, collection or return. **Exact rule (§19, G1–G3, G9):** commissionable collected value of an invoice = min(collections allocated, goods value after discounts − returned goods credit) — goods first; VAT, delivery charge and round-off never earn commission; a return reduces the base only by collected goods value it takes back; the rate in force on each event's date applies; each line rounded half up to ৳0.01.
- **Shared definitions with targets (§4 M4):** "invoice's rep" = the rep stamped at posting (B6); "allocated in the month" = allocation posted in the month (Asia/Dhaka); "returns in the month" = returns posted in the month. Commission and target achievement read these through **one query layer**, so they cannot disagree. Intended difference: the commission base deducts returns from collections (decision 10), while collection achievement does not (B8).
- **Clawback:** a return, a collection reversal or an allocation change that affects an invoice of an already posted month appears as a negative (or positive) adjustment line in the **next** open statement; the posted statement never changes.
- **Workflow:** calculate (draft) → submit → **independent second-person approval** (always, P5-Q8) by a user holding `sr:APPROVE` **and** `accounting:APPROVE` (B3) → posted on approval: `Dr 6800 Commission Expense / Cr 2300 Commission Payable (rep)`. Recalculation of a draft allowed; a posted statement is immutable; one statement per rep and month (database unique).
- **Payment:** `Dr 2300 (rep) / Cr money account` under the overdraw policy, posted with `sr:POST`; or offset (M2).
- **Reports:** commission statements per SR/DSR and month; payable balances.

### M4 — Targets and performance (P2)
- Per rep and month: sales target and collection target (amounts ≥ 0) (P5-Q10).
- **Achievement (B8):**
  - **Sales achievement** = net value of invoices **posted in the month** whose rep is this rep − net value of sales returns **posted in the month** on invoices whose rep is this rep.
  - **Collection achievement** = posted collections **allocated in the month** to invoices whose rep is this rep (whoever collected).
  - Same definitions of "invoice's rep" and "in the month" as commission (§4 M3), from the same query layer.
- Editable until that month's commission statement for the rep is posted; then frozen (database guard).
- Performance report and dashboard widget: the SR sees their own; managers see all reps they may view.

### M5 — Reports menu, XLSX, server-side PDF (P1)
- **Reports menu (P5-Q11):** one catalogue showing only the reports the user may see. Phase 3 registers and Phase 4 statements stay in their menus and are linked here. **One report service** feeds screen, CSV, XLSX, PDF and print.
- **Reports:**
  - Sales: by product, category, brand, customer, SR/DSR, area, channel; period comparison.
  - Collections: by SR/DSR, by money account; field collections vs deposits.
  - Customer receivables and ageing (existing due list / ageing, plus by SR/DSR and area).
  - Profit: gross profit by product, category, customer, SR (cost-bearing: existing `reports` rights).
  - Stock: summary, movement summary, slow / non-moving, reorder list.
  - Purchases: by supplier and product.
  - Supplier dues and ageing.
  - SR/DSR Receivable: balances, statements, deposits, shortages, offsets.
  - Commission statements.
  - Target achievement.
  - SMS / e-mail delivery log.
- **Exports:** CSV (exists), XLSX, PDF, print; identical figures to the screen; header with company, report, filters, generated by and time; totals. CSV and XLSX cells written as values, never formulas (injection-safe). Row and date-range caps; large exports streamed. Every export audited.
- **Library audit first (P5-Q13):** Step 8 begins with a written audit of candidate XLSX and PDF libraries (`npm audit`, licence, install scripts, dependency tree, maintenance, size). The audit and the chosen libraries are shown to the owner before use; if none is safe, an alternative (e.g. a minimal XLSX writer with Node's `zlib`) is proposed for approval.
- **Bangla in PDF (P5-Q13):** an embedded Bangla-capable font (licence checked, e.g. an OFL-licensed Noto font) with correct shaping of conjuncts; tested with Bangla sample names (synthetic).
- **As built (Step 8, 22-12-2026):** docs/PHASE5_STEP8_PLAN.md (OD-25 – OD-30; records §11 – §14); workflows in docs/WORKFLOWS.md §12. Font: Hind Siliguri (OD-26). The menu item appears with Step 9.

### M6 — SMTP e-mail, SMS adapter, worker (P1)
- **Channels (P5-Q15):** SMTP e-mail; SMS through an adapter interface with a **log-only driver** (development, tests, CI, and production until a provider is approved). No real provider is selected, integrated or activated in Phase 5.
- **Credentials:** only environment variables (`SMTP_*`, `SMS_*`); never in the database, logs, audit data, API responses, error messages or the repository; tests prove redaction.
- **Events (P5-Q16):**
  1. **Low-stock alert → staff** (users allowed to view stock) when the Phase 3 in-app low-stock notification fires; settings on / off.
  2. **Payment received → customer** when a collection is posted (SMS and / or e-mail per settings), unless the customer opted out of that channel.
  3. **Due reminder → customers, manual bulk**: a user selects customers with dues (filters: area, SR, overdue days), previews, and queues; opted-out customers are skipped and shown as skipped.
- **Templates:** per event and channel, placeholders validated, preview; edited with `messaging:EDIT`.
- **Opt-out:** two flags per customer (SMS, e-mail); changing them is audited.
- **Duplicate prevention:** a deduplication key per message (event, document or reminder batch, customer, channel) enforced by a unique database rule; bulk reminders to the same customer and channel are refused within a configurable window.
- **Outbox (P5-Q17):** the message row (`QUEUED`) is written in the business transaction; **the worker** (`npm run worker`, separate process) sends it afterwards, with retries and exponential back-off, then `SENT` or `FAILED` (attempts, provider reference, sanitised error). A stopped worker only delays messages; postings never fail because of messaging. Each row is claimed with a row lock so two workers never send the same message.
- **Worker and the write key (P5-Q17):** the worker uses the same database connection settings and `DMS_DB_WRITE_KEY` from the server environment (it writes audit rows through the attested path); documented in README / DATABASE.md; no new database user (role separation is Phase 6).
- **Delivery log:** report and screen with `messaging:VIEW`.

### M7 — Staff and salary (P2)
- **Employee profile (P5-Q18):** code, name, designation, mobile, e-mail, address, join date, status, link to user / rep. **No NID**: the existing `employees.nid` column **stays but is not used** (B4); the application neither reads nor writes it, and no form or export shows it. Profile without salary fields is visible under the existing `staff` permissions.
- **Salary (P5-Q18, Q19, B4):** monthly salary sheet: one line per employee with gross salary, allowances, deductions; **net = gross + allowances − deductions** (≥ 0; deductions reduce pay). Workflow: draft (`salary:CREATE`) → submit → **independent second-person approval** (`salary:APPROVE`, maker ≠ checker) → posted: **`Dr 6100 Salaries & Wages (net) / Cr Salaries Payable (employee, net)`** per line; payment: `Dr Salaries Payable (employee) / Cr money account` (`salary:POST`, overdraw policy). One sheet per month; posted sheets immutable; corrections by reversal (Phase 4 D7 policy) or in the next month.
- **Salary visibility (P5-Q19, B2):** salary amounts, sheets, employee detail on salary accounts and salary reports require the new **`salary`** permission, granted only to **Admin and Accountant** (Super Admin's authority unchanged). `staff` keeps employee profiles only, so the Manager's existing `staff` grants never reveal salaries.
- **As built (Step 6, 20–22-12-2026):** docs/PHASE5_STEP6_PLAN.md and the sub-step plans 6c–6f; workflows in docs/WORKFLOWS.md §10; database objects in docs/DATABASE.md §12. Accounts actually used: **6100 Salaries & Wages** (system account `SALARIES_EXPENSE`) and **2410 Salaries Payable (Payroll)** (`PAYROLL_PAYABLE`, employee on every line, posted only by salary documents and their reversals). Additionally built: salary structures; maker-checker rules S7, S10, S10b, P1, P5, Q1, Q3 in the services and the database; whole-sheet and payment reversal; Pay sheet; salary masking in ledgers, dashboard and audit viewer (S11, P6; residual risk Q4); salary reports SR1–SR6; payslip and sheet print (browser print; PDF is M5 / Step 8). The legacy `employees.nid` and `employees.salary` columns are never read or written (S13). Menus stay hidden until Step 9 (`DELIVERED_PHASE`).

---

### 4.1 Worked example — collection rep ≠ invoice rep (C1)

Illustrative figures only (rates are examples, not proposed values). Customer **X**.

| Date | Event | Rep attached | Journal |
|---|---|---|---|
| 10-01 | Invoice **INV-1** ৳20,000 posted | **A** (SR, X's rep at posting) | `Dr 1200 AR (X) 20,000 / Cr Sales …` (Phase 3, unchanged) |
| 01-02 | X reassigned A → **B** (DSR), with reason | — | none (assignment history only) |
| 05-02 | Invoice **INV-2** ৳15,000 posted | **B** | `Dr 1200 AR (X) 15,000 / Cr Sales …` |
| 10-02 | Field collection **FC-1** ৳25,000 entered by B (pending) | — | none |
| 11-02 | FC-1 posted by an Accountant (not B) | **B** (X's rep at posting) | `Dr 1250 SR/DSR Receivable (B) 25,000 / Cr 1200 AR (X) 25,000` |
| 11-02 | FC-1 allocated: INV-1 ৳20,000, INV-2 ৳5,000 | — | none (allocation records) |
| 12-02 | B deposits ৳24,000 | B | `Dr Cash 24,000 / Cr 1250 (B) 24,000` → ৳1,000 stays on B's SR Receivable (shortage, M2) |

**D1 variant:** had **A** entered FC-1 on 25-01 (entry rep A) and the posting been attempted on 11-02 (after the reassignment to B), posting would be **blocked**. FC-1 is cancelled with a reason (audited); a new entry is made under B's assignment if B holds the cash, or the cash A holds is otherwise handled through A's own records; **no** journal ever debits B for cash A holds.

**D3 variant:** had X paid ৳25,000 at the office counter instead, the Phase 3 journal `Dr Cash 25,000 / Cr 1200 AR (X) 25,000` posts unchanged, with **B** recorded for reports only; commission and achievement are exactly as below.

**February commission statements** (example rates A 2 %, B 1.5 %):
- **A:** INV-1 allocation ৳20,000 × 2 % = **৳400** → `Dr 6800 400 / Cr 2300 Commission Payable (A) 400`. A gets commission although A neither collected nor holds the cash.
- **B:** INV-2 allocation ৳5,000 × 1.5 % = **৳75** → `Dr 6800 75 / Cr 2300 (B) 75`.

**February collection achievement (B8):** A ৳20,000; B ৳5,000. **SR Receivable:** only **B** (৳25,000 debit, ৳24,000 credit, ৳1,000 open). The rep of a posted invoice or collection never changes after a later reassignment.

**Later return (clawback):** a return on INV-1 posted on 03-03 that reduces the collected value by ৳2,000 appears in **A's** March statement as −৳2,000 base (−৳40); the posted February statement stays unchanged.

## 5. Database changes (forward-only, after `20261219001100`)

| Migration (proposed name) | Contents |
|---|---|
| `20261220000000_phase5_enums` | New enum values (e.g. `ApprovalType`: `COMMISSION_STATEMENT`, `SR_SHORTAGE_WRITE_OFF`, `COMMISSION_OFFSET`, `SALARY_SHEET`, the SR-deposit-reversal and field-collection-reversal types (E1, F1); `JournalSource`: `SR_COLLECTION`, `SR_DEPOSIT`, `SR_WRITE_OFF`, `COMMISSION`, `COMMISSION_OFFSET`, `COMMISSION_PAYMENT`, `SALARY`, `SALARY_PAYMENT`; `DocType` sequences). Separate migration (PostgreSQL cannot use a new enum value in the same transaction). |
| `…000100_phase5_sr` | `areas` table (unique normalised name); `sales.salesRepId` stamped at posting and checked against the active assignment (B6); rep columns (area id, user link); assignment history (end date, ended by, reason) with one active assignment per customer; field-collection status on `sales_payments` (`PENDING` → `POSTED` / `CANCELLED`, then `POSTED` → `REVERSED`), **entered by**, **entry rep** (recorded at entry, D1), **rep stamped at posting** (must equal the entry rep and the active assignment, assignment row locked; immutable once posted; poster ≠ entry creator — C1, C2, D1), cancellation fields (who, when, mandatory reason; `CANCELLED` final, never posted or restored; only `PENDING` may be cancelled; canceller = entry creator or holder of `sr:POST` — D1, E2); field-collection reversal rule (both permissions, reason, threshold model via the stored setting; **≤ threshold: reverser ≠ the collection's original poster** (F1); **> threshold: only through an approved request**, approver ≠ requester and entitled; SR Receivable of the rep never below zero at commit; period lock and D8 date — E1, F1); office-collection **reporting rep** column (nullable, information only, no ledger effect — D3); `sr_deposits` and deposit reversals (C3, D2: both permissions; ≤ threshold direct with reason and reverser ≠ original poster; > threshold only through an approved request, maker ≠ checker; threshold read from the stored Phase 4 setting), write-off and offset documents; guards (hierarchy one level, no cycles, deposit ≤ balance, posted immutable, no delete, no truncate). |
| `…000200_phase5_commission` | Statement lines (invoice, collection, return, clawback); rule overlap exclusion; one statement per rep and month; posted immutable; guards; `dms_may_decide()` replaced (`CREATE OR REPLACE`) to include the new approval types (incl. SR-deposit and field-collection reversal requests: approver holds `sr:APPROVE` + `accounting:APPROVE`, approver ≠ requester) — **kept identical to `canDecide`**. |
| `…000300_phase5_targets` | Constraints on `sales_targets` (month boundaries, amounts ≥ 0) and the freeze after the commission statement posts. |
| `…000400_phase5_staff_salary` | Salary sheet and lines (gross, allowances, deductions, net; CHECK net = gross + allowances − deductions ≥ 0); journal line rule: Salaries Payable lines carry `employeeId`; posted immutable; guards. |
| `…000500_phase5_messaging` | Customer SMS / e-mail opt-out flags; `sms_logs` columns (dedup key unique, parts, next attempt, claimed at); status only moves forward; rows never deleted. |
| Last | `dms_no_truncate` on every new protected table; any `db:verify` helper functions. |

- No existing migration edited, renamed or deleted; no existing column renamed or dropped (`employees.nid` stays, unused — B4); no existing data changed.
- **Seed additions (idempotent, additive):** accounts **Salaries Payable** (liability) and **SR/DSR Cash Shortage Write-off** (expense, 6000 group, B7) — exact codes fixed at implementation and documented; the new permission keys (`salary` module; field-collection entry) and their grants to the approved roles only (B2, B3); message templates. No existing grant is changed or removed.
- **Stored values:** no balances. SR Receivable, Commission Payable and Salaries Payable are always computed from journal lines; statement and sheet amounts are document figures re-checked by `db:verify`.
- Table and column names are fixed at implementation and documented in DATABASE.md §12.

---

## 6. API and backend

- Same patterns: `handler({ permission, body, query, idempotent })`, CSRF, Zod, `{ error: { code, message, details } }`, 422 validation.
- Every posting through the posting engine (period lock, row locks, balanced); every write in `withTx` (write key); every approval through `requestApproval` / `decideApproval` / `canDecide`, mirrored by `dms_may_decide()`.
- Services: `sr/areas`, `sr/assignments`, `sr/scope` (self-service scoping), `sr/field-collections`, `sr/deposits`, `sr/shortages`, `sr/commission`, `sr/targets`, `staff/employees`, `staff/salary`, `messaging/templates`, `messaging/outbox`, `messaging/drivers/{log, smtp, sms-adapter}`, `reports/*` (one query layer for all formats), `worker/` (entry `npm run worker`).
- Indicative endpoints (permission in brackets): `/api/v1/areas` (`sr:EDIT` to change, B1), `/api/v1/sr/{id}/assignments`, `/api/v1/customers/{id}/assignment`, `/api/v1/field-collections` (entry: field-collection permission — reps for own customers, Admin / Accountant for any; post: `sr:POST`, poster ≠ creator; no rep field accepted; posting refused with a specific error when the assignment changed since entry; `…/:id/cancel` (creator or `sr:POST`; mandatory reason; pending only — E2), `…/:id/reverse` (`sr:APPROVE` + `accounting:APPROVE`; reason; ≤ threshold direct, refused when the caller posted the collection (F1); > threshold creates a request decided through the approvals inbox, approver ≠ requester; refused below zero — E1, F1) — C1, C2, D1, E1, E2), `/api/v1/sr-deposits/:id/reverse` (direct ≤ threshold or request > threshold; both permissions — C3, D2), `/api/v1/sr-deposits`, `/api/v1/sr-write-offs`, `/api/v1/commission-offsets` (approve: `sr:APPROVE` + `accounting:APPROVE`), `/api/v1/commission-rules`, `/api/v1/commission-statements` (calculate, submit, decide, pay), `/api/v1/targets`, `/api/v1/employees`, `/api/v1/salary-sheets` (`salary:*`), `/api/v1/messaging/templates`, `/api/v1/messaging/reminders`, `/api/v1/messaging/log`, `/api/v1/reports/{key}?format=json|csv|xlsx|pdf`.
- Startup check (P5-Q20): read **both** `log_parameter_max_length` **and** `log_parameter_max_length_on_error` (via `current_setting(name, true)`) and warn **separately for each** setting whose value is not `0`; if a setting cannot be read, warn that it could not be verified (never treat it as safe). The warning names only the setting, its numeric value and the expected value `0`; it never contains parameter values, query text, credentials, the write key or any other secret. The same two checks appear as `db:verify` warning lines.

## 7. Frontend and UI

- `DELIVERED_PHASE = 5` at the end: **Staff**, **Reports**, **SMS & Email** menus appear; SR & DSR menu expanded (areas, reps, assignments, field collections, deposits, shortages, commission, targets).
- Purple / white style; filters, totals, pagination; confirmation dialogs for post, approve, reverse; print layouts; every button works.
- SR self-service: mobile-friendly pages for own customers, order entry, field collection entry, own statement / commission / targets.
- Reports page: grouped catalogue, filters, table, CSV / XLSX / PDF / Print.
- Messaging: templates with preview, bulk due reminder with preview and skipped (opted-out / duplicate) list, delivery log.
- Dashboard widgets (permission-scoped in page and API): SR Receivable outstanding, commission payable, target achievement.

## 8. Roles and permissions

- **Phase 1–4 permissions unchanged (P5-Q19, B3).** No existing grant is removed or changed; new permissions are **added by the seed** (idempotent) to the roles named below only.
- Existing modules used as they are: `sr`, `staff` (employee profiles only), `reports`, `messaging`.

| Action | Permission | Roles that hold it |
|---|---|---|
| Manage areas (B1) | `sr:EDIT` (existing) | as today: Super Admin, Admin, Manager, Sales Manager |
| Assign / reassign customers (P5-Q4) | `sr:EDIT` (existing) + reason | as above |
| Enter a field collection (B3) | **new** field-collection entry permission (exact key fixed at implementation; it must not be `sr:CREATE`, which creates reps) | Sales Representative — own assigned customers only; **Admin, Accountant** — any customer (C2); added by the seed |
| Post field collections (never one's own entry, C2), deposits, commission payments | `sr:POST` (existing) | as today: Super Admin, Admin, Accountant, Manager, Sales Manager |
| Approve commission statements, shortage write-offs, commission offsets (B3) | `sr:APPROVE` **and** `accounting:APPROVE`, maker ≠ checker | Admin, Accountant (Super Admin) |
| Reverse an SR deposit (P5-Q8, C3, D2) | `sr:APPROVE` **and** `accounting:APPROVE`; reason always; ≤ threshold direct, never by the original poster; > threshold request + independent second person, maker ≠ approver | Admin, Accountant (Super Admin) |
| Cancel a pending field collection (D1, E2) | entry creator (own entry) **or** `sr:POST`; mandatory reason | Sales Representative — own entries only; Admin / Accountant — own office entries; every `sr:POST` holder (Super Admin, Admin, Accountant, Manager, Sales Manager) — any pending entry |
| Reverse a posted field collection (E1, F1) | `sr:APPROVE` **and** `accounting:APPROVE`; reason; ≤ threshold direct, **never by the collection's original poster** (F1); > threshold request + independent approver holding both permissions, requester ≠ approver | Admin, Accountant (Super Admin) |
| Office collections (D3) | `sales:POST` / `sales:APPROVE` (existing, Phase 3) | unchanged |
| Salary: view, create, post, approve, export, print (B2) | **new** `salary` module | **Admin, Accountant only** (Super Admin unchanged); no other role |
| Reports, exports | `reports:*` (existing) + the module's own view permission | as today |
| Templates, bulk reminders, delivery log | `messaging:*` (existing) | as today |

- Super Admin's authority is unchanged (it holds every permission, re-synchronised by the seed as today).
- Every new permission enforced in backend services and API routes, with tests per role.
- Maker ≠ checker in service **and** database for field collections (entry creator ≠ poster, C2), commission statements, write-offs, offsets, salary sheets, deposit reversals (C3, D2: direct reverser ≠ original deposit poster; requester ≠ approver) and field-collection reversals (E1, F1: direct reverser ≠ original collection poster; requester ≠ approver); `dms_may_decide()` mirrors `canDecide()` for each new approval type (B3, C3: `sr:APPROVE` + `accounting:APPROVE`; salary sheets: `salary:APPROVE`).

## 9. Security requirements

### 9.1 Required in Phase 5
| Requirement | Why |
|---|---|
| New approvals and audit writes only through `withTx` / write key; `dms_may_decide()` updated in the same migration as each new approval type; a test compares it with `canDecide` for every type and role | Drift would block real approvals or accept ones the app refuses |
| Guards (posted immutable, no delete, no truncate, maker-checker) on every new table; direct-SQL attack tests per table | Phase 4 standard |
| SR self-service scoping in service layer; IDOR tests (by id, by list filter, by export) | P5-Q5 |
| SMTP / SMS credentials only in environment variables; never logged / audited / returned; fixed gateway hosts (no user-supplied URL), TLS, timeouts; sanitised errors | Standing rule, P5-Q15 |
| No real SMS / e-mail from tests or CI (log-only driver; test fails if a real driver is configured in test mode) | P5-Q15 |
| Message deduplication and opt-out enforced in service and database | P5-Q16 |
| Worker: idempotent claiming (row lock), retries, uses the write key from the environment only | P5-Q17 |
| XLSX / CSV injection safe; PDF built from data, not user HTML; library audit before adoption | P5-Q13 |
| Salary data only behind the new `salary` permission (Admin, Accountant; Super Admin), in UI, API, exports and reports | P5-Q19, B2 |
| Direct reversals (≤ threshold) never by the original poster — SR deposits (D2) and field collections (F1) — enforced by service and database guard; above-threshold reversals only via approved requests, `dms_may_decide` ↔ `canDecide` | D2, E1, F1 |
| No NID (column kept, unused); personal data minimised; synthetic test data only | P5-Q18, B4, public repository |
| Parameter-logging warning (startup and `db:verify`) covering **both** `log_parameter_max_length` and `log_parameter_max_length_on_error`, neither silently skipped (unreadable = warning); no parameter value or secret in the warning; production docs require both = `0` | P5-Q20 |
| Phase 1–4 security suites keep passing; new security regression tests | Standing rule |

### 9.2 Phase 6 (unchanged decisions; still **open** limits)
- Table-owner privilege separation; migration-owner vs runtime database roles.
- The holder of both the database login and `DMS_DB_WRITE_KEY` can act as an entitled user. *(Correction 23-12-2026: the role separation does not close this; docs/PHASE6_PLAN.md §3.)*
- CSP (nonces) and HSTS (at the HTTPS reverse proxy).
- Attachments and their storage with the backup / restore design (P5-Q12); performance; drills; deployment.
- **Unlinked raw reversals of Phase 2–3 document entries** (R1 §18.3 point 5): the database accepts a `REVERSAL` journal of, for example, an office collection, invoice, purchase or supplier-payment entry that is not recorded by its document (no application route does this). Closed in Phase 5 only for the Phase 5 documents (migration `20261220000500`); the Phase 2–3 equivalent is a Phase 6 open item.

These stay documented as **open** in every Phase 5 document; Phase 5 does not claim to solve them.

## 10. Data integrity and audit

- Every posting balanced, period-locked, with `salesRepId` on 1250 / 2300 lines and `employeeId` on Salaries Payable lines (engine + database).
- Posted documents never change; corrections by reversal or next-period adjustment (clawback).
- Every change audited (who, what, when — server time —, before / after, request id); assignment changes and opt-out changes included; field-collection entry (with entry rep), blocked posting attempts (D1), cancellation with reason (D1), deposit reversals and requests (D2), cancellations (E2: who, when, why) and field-collection reversals and requests, including refused attempts (E1, F1: actor, original poster, path direct / request, reason, approver), all audited.
- **New `db:verify` checks (proposed; 27 → about 34; final count fixed at implementation):**
  1. 1250 SR Receivable = Σ rep balances; every line has a rep.
  2. Field collections: AR credit = SR Receivable debit per document, to the collection's rep; every posted collection's rep was the customer's active rep at its posting, equals its entry rep, and its poster ≠ its entry creator (C1, C2, D1); every cancelled entry has a reason, canceller and time, no journal, and was never posted (D1, E2); every reversed field collection has exactly one mirror journal and a reason (reversal approval details: check 5) (E1); no rep's SR Receivable is below zero (E1); office collections never touch 1250 (D3); every posted deposit / write-off / offset has one journal and stays within the balance at posting; write-offs post only to the SR/DSR Cash Shortage Write-off account (B7).
  3. 2300 Commission Payable = Σ posted statements − payments − offsets, per rep.
  4. Each posted commission statement recomputes from posted data and its rule (clawbacks included), using each allocation's **invoice** rep (C1).
  5. **Approval reconciliation.** Every posted commission statement, write-off, offset, salary sheet, **SR deposit reversal and field-collection reversal** was approved by a different, entitled user (same approach as the Phase 4 checks, e.g. `dms_approval_ok`). For both reversal types (C3, D2, E1, F1), using the configured `posting.journalApprovalThreshold` and the reversal journal's total debits (≤ setting = direct, strictly > setting = request):
     - **Direct reversal (≤ threshold):** the reverser held **both `sr:APPROVE` and `accounting:APPROVE`**; the reverser is **not the original poster** of that deposit / field collection; a reason is present; no approval request is attached.
     - **Above-threshold reversal:** an **approved** reversal request of the matching type exists for that document, used once; **requester ≠ approver**; the approver held **both `sr:APPROVE` and `accounting:APPROVE`**; a reason is present.
     - **O1 preserved:** the check does **not** flag an above-threshold reversal whose approver is the original poster, provided the approver is not the requester and held both permissions.
     - A direct reversal above the threshold, or a request-path reversal at or below it, is reported as a failure.
  6. Salaries Payable = Σ posted sheets' net − payments, per employee; each sheet line's net = gross + allowances − deductions and its journal is `Dr 6100 net / Cr Salaries Payable net` (B4).
  7. Customer assignments: at most one active rep (SR or DSR) per customer; Walk-in never assigned; every posted invoice's rep was the customer's active rep at its posting (B5, B6).
  8. Message log: valid status transitions; no opted-out send; no duplicate dedup key; no configured secret in any row.
- Plus the P5-Q20 parameter-logging warnings (warnings, not failing checks): one line each for `log_parameter_max_length` and `log_parameter_max_length_on_error` when not `0` or not readable; no parameter value or secret in the output.

## 11. Testing strategy

- **Unit:** commission maths and clawback (decimal, rounding, Asia/Dhaka month boundaries), template rendering, phone / e-mail validation, dedup keys, XLSX / PDF writers (structure, injection, Bangla font), permission matrix; salary net formula (B4); parameter-logging warning logic for each of the two settings (0 → no warning; non-zero → warning naming only that setting; unreadable → warning; no secret in output) (P5-Q20); `db:verify` check 5 fixtures: direct reversal by a non-poster with both permissions passes, by the original poster fails, above-threshold approval by the original poster who is not the requester passes (O1), requester = approver fails, approver lacking either permission fails — for SR deposits and field collections; target achievement and commission base from the same fixtures agree as defined (B8, §4 M3).
- **Integration (real PostgreSQL):** each workflow end to end; direct-SQL attacks on every new table (insert posted, update, delete, truncate, forged approval, wrong key); concurrency (two deposits for the last taka, two statements for one month, two workers claiming one message, simultaneous reassignments); period lock on every new posting path; `canDecide` ↔ `dms_may_decide` comparison; self-service scoping (IDOR); salary visibility for every role (only Admin, Accountant, Super Admin, B2); approval refused without both `sr:APPROVE` and `accounting:APPROVE` (B3); a Sales Representative cannot enter a collection for another rep's customer or post anything (B3); invoice rep stamped at posting and not overridable by API (B6); reassignment between draft and posting changes the stamped rep (B6); DSR as assigned rep earns commission (B5); write-off journal account (B7); existing role grants unchanged after seed ×2 (B3); collection rep stamped at posting, no rep accepted from the API, database refuses a mismatched rep (C1); the §4.1 example as a test — one collection split over two invoices of different reps credits each invoice's rep, SR Receivable only the collection's rep (C1); reassignment after posting changes nothing (C1); Admin / Accountant enter, a different `sr:POST` user posts, the creator's own post refused in service and by direct SQL (C2); deposit reversal refused without both permissions, without a reason, by the original deposit poster (≤ threshold), above the threshold without an approved request, and by the requester as approver; at the configured threshold (default ৳50,000.00) direct, threshold + ৳0.01 needs approval (C3, D2, Phase 4 R12); D1: entry records the rep; reassignment then posting refused (service and direct SQL); concurrent reassignment and posting cannot both win; cancellation requires a reason, is audited and leaves no journal; a cancelled entry cannot be posted or revived; a new entry under the new rep posts normally; D3: office collection records the reporting rep, journal identical to Phase 3, no 1250 line, commission and achievement unchanged; all existing Phase 3 collection tests pass unchanged; E2: creator cancels own entry, a Sales Representative cannot cancel another's entry, an `sr:POST` user cancels any pending entry, reason mandatory, cancelled entry cannot be posted or restored (service and direct SQL), posted entry cannot be cancelled; E1 / F1 (threshold read from `posting.journalApprovalThreshold`, never hard-coded; at the setting value = direct path, setting + ৳0.01 = request path): (1) the original poster's direct reversal of their own collection ≤ threshold is refused; (2) another user holding both permissions reverses it directly ≤ threshold, and only with a reason; (3) a user lacking either `sr:APPROVE` or `accounting:APPROVE` cannot reverse or approve; (4) > threshold needs an approved request decided by an independent approver; (5) the requester cannot approve own request; (6) a direct-SQL reversal by the original poster ≤ threshold is refused by the database guard; (7) refused when it would make the rep's SR Receivable negative (deposit reversed first, then allowed), concurrent reversal and deposit cannot both win, refused into a locked period (D8 date rule applied), posted collection rows never updated except the status / reversal fields and never deleted, every attempt (including refused ones) audited, commission clawback appears in the next statement.
- **E2E (Playwright):** areas; rep and assignment with reason; SR login → own customers → order → field collection → office posts (creator cannot post own entry); office entry by Accountant posted by another user; reassignment between entry and posting → posting blocked → cancel with reason → new entry posts (D1, E2); field collection reversal blocked after deposit → deposit reversal → collection reversal by a user other than the poster (E1, F1); the poster's own direct reversal refused in the UI (F1); above-threshold field-collection reversal request → approved by a second user (E1); deposit and deposit reversal (≤ threshold direct, > threshold request + approval, D2); shortage write-off with second user; commission calculate → approve → post → offset / pay; targets; salary sheet with maker-checker; templates and bulk due reminder (log-only driver); Reports with CSV / XLSX / PDF downloads; permission refusals. Existing 42 E2E unchanged.
- No real SMS / e-mail in any test; no test skipped, disabled or weakened.
- **Upgrade test:** `main` @ `712fded` built, its E2E run fills a Phase 4 database; then Phase 5 migrations, seed ×2, `db:verify`, table comparison, attacks on existing data, workflow smoke. **Fresh DB** test; backup → restore round trip. CI both jobs.

## 12. Migration and upgrade strategy

1. Backup with the app (and worker) stopped (`scripts/backup.sh`).
2. `npx prisma migrate deploy` (23 → 23 + n), `npm run db:seed` (adds new accounts, permissions, templates; keeps the write key), `npm run db:verify`.
3. New environment variables documented in `.env.example` (SMTP, SMS adapter selection — log-only by default —, worker settings). The app and worker start without SMTP / SMS credentials (messages stay queued or are logged by the log-only driver, shown as "not configured").
4. Start the app, then `npm run worker`.
5. Failed upgrade: `scripts/restore.sh` (Phase 4 procedure).

## 13. Documentation

- `docs/PHASE5_PLAN.md` (this plan after approval; as-built and deviations at the end).
- `docs/DATABASE.md` §12; `docs/WORKFLOWS.md` §10; `DEVELOPMENT.md` (Phase 5 section, steps, test results, security scan, decisions log); `README.md` (worker, new env vars, production notes incl. parameter logging: both `log_parameter_max_length` and `log_parameter_max_length_on_error` must be `0`); `.env.example`.
- The XLSX / PDF library audit (Step 8) recorded in DEVELOPMENT.md.
- Phase 4 open security limits repeated as open.

## 14. Risks and dependencies

| Risk | Level | Mitigation |
|---|---|---|
| Commission edge cases (partial collections, returns across months, reversed collections) | High | Statement lines per invoice / collection / return; clawback rule; recompute check in `db:verify`; tests |
| SR cash handling errors / fraud | High | Entry ≠ posting user (C2); rep stamped automatically (C1); entry rep must match at posting (D1); controlled cancellation (E2) and reversal never below zero (E1); no direct self-reversal by the poster (D2, F1); deposit ≤ balance; second-person write-off / offset; rep statements; `db:verify` |
| `dms_may_decide` drifting from `canDecide` | High | Same migration; automated comparison test |
| Self-service data leaks (IDOR) | High | Service-layer scoping; tests by id, list and export |
| Salary data exposure (Manager already holds `staff`) | Medium | Separate `salary` permission (B2); tests per role |
| XLSX / PDF library advisories; Bangla shaping | Medium | Audit first, owner approval (P5-Q13); font test |
| No SMS provider approved | Medium | Adapter + log-only driver in every environment, production included; no provider selected, integrated or activated in Phase 5 |
| Worker adds a runtime component | Medium | Idempotent, documented; postings independent of it |
| Personal data in a public repository | Medium | Synthetic data only; no NID |
| Report performance | Medium | Caps, indexes, streaming; tuning in Phase 6 |
| Scope size | High | Steps with owner review and green CI before the next (P5-Q21) |
| Phase 4 open security limits | Medium | Unchanged, documented, Phase 6 |

Dependencies: merged Phases 1–4 (`712fded`). External: SMTP server details (only for real e-mail sending). No SMS provider is approved; real SMS sending is outside Phase 5.

## 15. Implementation steps (each: code, tests, migration if any, docs → push → green CI → owner review, P5-Q21)

| Step | Work | Module |
|---|---|---|
| 0 | Docs: DEVELOPMENT.md shows Phase 4 completed and merged; this final plan added as `docs/PHASE5_PLAN.md` | — |
| 1 | Migrations (enums first) and engine changes: new journal sources, 1250 / 2300 / Salaries Payable line rules, `dms_may_decide` update, new permissions | M10 |
| 2 | Areas, rep profiles, hierarchy, customer assignments, self-service scoping | M1 |
| 3 | Field collections (entry, posting, cancellation E2, reversal E1 / F1), deposits (+ reversal D2), shortage write-off, commission offset documents | M2 |
| 3R | R1: compensating reversal documents for posted shortage write-offs and commission offsets (enum migration first, then the table and guards), approvals routing, UI, tests, `db:verify` checks, the Phase 5 raw-reversal guard — **design approved in §18 (owner, 17-12-2026)** | M2 |
| 4 | Commission rules, monthly statements, approval, posting, payment, clawback | M3 |
| 5 | Targets and performance | M4 |
| 6 | Staff profiles; salary sheets, approval, posting, payment | M7 |
| 7 | Messaging: templates, opt-out, dedup, outbox, SMTP, SMS adapter with log-only driver, worker, three events | M6 |
| 8 | Library audit (owner approval), Reports menu, reports, XLSX, PDF with Bangla font | M5 |
| 9 | `db:verify` Phase 5 checks, parameter-logging warning, dashboard widgets, `DELIVERED_PHASE = 5` | M10 |
| 10 | Final verification: full regression, upgrade test, security scan, docs, PR description | all |

One draft PR from a `phase-5` branch (created only after the separate implementation authorization); no merge without separate permission.

## 16. Acceptance criteria

1. Every in-scope module works end to end in UI and API; every button works.
2. All Phase 1–4 tests still pass; all new tests pass; nothing skipped, disabled or weakened.
3. New migrations forward-only and in order; the 23 existing unchanged; fresh DB and Phase 4 → 5 upgrade pass; schema diff empty; seed idempotent.
4. `db:verify` passes all checks (27 + new) on fresh, upgraded and E2E databases; the parameter-logging warning works for **each** of `log_parameter_max_length` and `log_parameter_max_length_on_error` (tested with each set to a non-zero value in turn, and unreadable), without exposing any parameter value or secret.
5. Direct-SQL attacks refused on every new table; approvals and audit only through the write key; maker-checker in database and application.
6. Commission statements and target achievement reproduce exactly from posted data with the shared definitions (P5-Q6, B5, B6, B8, C1), monthly, with clawbacks; the §4.1 example produces exactly the stated journals and figures.
7. SR Receivable, Commission Payable and Salaries Payable reconcile to their sub-ledgers; D10 holds.
8. SR self-service users see and change only their own data (UI and API); they enter field collections only for their own assigned customers and never post or approve (B3); no user posts a field collection they entered (C2); a field collection never posts after its customer's rep changed (D1); deposit reversals follow C3 / D2; office collections keep the Phase 3 journal (D3); pending entries are cancelled only per E2 and never revived; posted field collections are reversed only per E1 / F1 (never directly by their original poster) and never leave a rep's SR Receivable negative.
9. Salary data only behind the `salary` permission (Admin, Accountant; Super Admin); salary journals `Dr 6100 net / Cr Salaries Payable net` (B4); Phase 1–4 permissions unchanged after seeding (B3).
10. No real SMS / e-mail sent by tests; credentials only in environment variables and never in logs; opt-out and dedup enforced; worker idempotent; postings independent of the worker.
11. XLSX / PDF match the screen, are injection-safe, show Bangla names; chosen libraries audited and approved; `npm audit` no high / critical.
12. Security scan: no Critical / High open; Phase 4 open limits documented as open.
13. Documentation complete; CI green on both jobs; repository public; no secrets or real data; PR stays draft until the owner approves the merge.

---

## 17. Confirmations and notes

All owner decisions P5-Q1 – Q21, B1 – B8, C1 – C3, D1 – D3, E1 – E2, F1, S1 and R1 are **DECIDED** (§1). The implementation points of R1 (§18.3) were approved by the owner; Step 3R implements them. Step 4 starts only on the owner's separate approval.

| # | Item | Rule (unchanged) | Status |
|---|---|---|---|
| O1 | **Above-threshold reversals — original poster as approver** (SR deposits D2; field collections E1, F1) | The original poster can **never directly reverse** their own posted deposit (D2) or field collection (F1). Above the threshold the requester and approver must be **different**, and the approver must hold **`sr:APPROVE` and `accounting:APPROVE`**. The original poster is **not** additionally barred from approving **another user's** above-threshold request, provided they are not the requester and hold both permissions. No further restriction on requester or approver. Applied identically to D2 and E1 / F1. | **CONFIRMED — NO CHANGE REQUIRED** (owner, 17-12-2026). Not a new decision; no approved decision modified. |

**Threshold note (no new decision):** Phase 4 D7 together with Phase 4 C2 and R12 does not use a hard-coded ৳50,000: it uses the existing admin-only setting `posting.journalApprovalThreshold` (default ৳50,000), and "above" means strictly greater than. To follow D7 without contradicting it (D2), the plan applies the **same setting** and the Phase 4 D8 reversal-date rule to SR deposit reversals (D2) and field-collection reversals (E1, F1). The ৳50,000 in the C3 and D2 decision rows is kept verbatim and means this setting's default.

**Implementation blockers:** none. External dependencies only for real sending: SMTP server details (configuration only) and a future approved SMS provider (not part of Phase 5).

*End of Phase 5 Final Plan. Awaiting the owner's separate, explicit Phase 5 implementation authorization; Phase 6 is not started.*

---

## 18. R1 impact assessment (Step 3 review, 17-12-2026) — APPROVED (owner, 17-12-2026); implemented in Step 3R

The owner approved all five points of §18.3 as proposed (point 1: option A; point 2: D8 date; point 3: refused while the rep is inactive; point 4: the approver who posted the document is its original poster, the requester is not barred; point 5: the raw-reversal gap closed for the Phase 5 documents, the Phase 2–3 equivalent recorded as a Phase 6 open item, §9.2) and authorized Step 3R only. Step 3 behaviour (commit `6a82bc7`) is unchanged; Step 3R adds the reversal path. Implementation: migrations `20261220000400_phase5_sr_adjustment_reversal_enums` and `20261220000500_phase5_sr_adjustment_reversals` (docs/DATABASE.md §12). `db:verify` check (c) checks the threshold in force at the time, the approval and the original-poster rule; it does not re-check the reverser's permissions at verification time (a later role change would report a correct historical reversal as wrong) — permissions are enforced when the reversal is written, by the service and the database guard.

### 18.1 Effect on the approved Step 3 behaviour
- **Unchanged:** field-collection entry, posting, cancellation and reversal; deposits and their reversal; requesting, approving, rejecting and posting write-offs and offsets; the SR/DSR Receivable and Commission Payable floors; every existing guard, permission and test.
- **Added only:** a new reversal path for *posted* write-offs and offsets. The existing rule "a decided write-off or commission offset never changes" stays exactly as it is under the recommended design (§18.3, point 1).

### 18.2 Impact by area

| Area | Impact |
|---|---|
| Database | **Two new forward-only migrations** after `20261220000300` (PostgreSQL cannot use a new enum value in the transaction that adds it, as in Step 1): `20261220000400_phase5_sr_adjustment_reversal_enums` — approval types `SR_WRITE_OFF_REVERSAL`, `COMMISSION_OFFSET_REVERSAL`; `20261220000500_phase5_sr_adjustment_reversals` — the reversal document table, its guard and deferred journal check, and `CREATE OR REPLACE` of `dms_may_decide` to add the two new types to the "both permissions" group (an additive redefinition in a new migration; no existing migration edited). No existing row changes. |
| Posting engine | **No change.** The existing `reverseJournal` produces the mirror entry (source `REVERSAL`, `reversalOfId` = original entry) and marks the original **journal entry** `REVERSED`, as for every Phase 3–4 reversal; the line rule `jel_rep_accounts` already allows a `REVERSAL` of an `SR_WRITE_OFF` / `COMMISSION_OFFSET` entry on 1250 / 2300. Reversals debit 1250 and credit 6860 or 2300, so neither the 1250 nor the 2300 floor can be breached. The Phase 4 D8 date rule and closed-year refusal apply as for other reversals. |
| Approvals | Two new approval types, decided by a user holding `sr:APPROVE` **and** `accounting:APPROVE` (`canDecide` ↔ `dms_may_decide`), requester ≠ approver, O1 preserved; routed in `approvals/decide.ts`; listed in the SR & DSR approvals inbox; an approved request posts the reversal in the approval transaction (as E1 / D2). |
| Permissions | **No new permission.** Uses `sr:APPROVE` + `accounting:APPROVE` (as E1 / D2). |
| Services / API / UI | New service functions (reverse, apply, decide), `POST /api/v1/sr-write-offs/[id]/reverse` and `/api/v1/commission-offsets/[id]/reverse`, a "Reverse" / "Request reversal" action on the write-off and offset lists, reversal shown against the original, new document numbers (`SWR-`, `COR-`, application setting, no migration). Refused attempts recorded with the existing `auditRefusal`. |
| Tests | New integration tests: direct reversal at the threshold (= direct, +0.01 = request), poster refused (direct), requester ≠ approver, O1 (poster approves another user's request), both permissions required, reason required, double reversal and concurrent reversal refused, pending-request duplicate refused, original row and its posting date unchanged, reversal journal mirrors the original with its own date, audit of every attempt and outcome, direct-SQL attacks (insert without approval, wrong journal, edit / delete of a reversal, edit of the original), rejection path. E2E: one write-off reversal. Existing tests unchanged. |
| `db:verify` | Proposed new checks (delivered with Step 3R rather than waiting for Step 9): (a) every write-off / offset reversal points to the mirror `REVERSAL` entry of its original's entry with the same amount; (b) each posted write-off / offset has at most one reversal, and its journal entry is `REVERSED` exactly when a reversal exists; (c) every reversal above the threshold carries an approved request of the right type decided by someone other than the requester, every direct one was made by a holder of both permissions who did not post the original. |

### 18.3 Points for the owner's review (no business rule invented)
1. **Document model (recommended: A).** **A** — a separate table `sr_adjustment_reversals` (own number, date, amount, reason, link to exactly one write-off **or** offset, reversal entry, approval, who and when); the original row stays exactly as posted (status `POSTED`), and "reversed" is shown from the existing reversal row (not stored twice). This matches R1 (2) and (8) literally and leaves the Step 3 guard untouched. **B** — add a `REVERSED` status and reversal fields on the original row, as Step 3 does for deposits and field collections; consistent with C3 / E1 but it edits the original row and needs a new enum value and a change to the Step 3 guard.
2. **Reversal date.** Proposed: the Phase 4 D8 rule already used by E1 / D2 — the original date while its period is open, otherwise today; the original's posting date is never changed.
3. **Inactive SR/DSR.** Reversing re-opens a balance on the rep (1250, and 2300 for an offset), but a rep can only be deactivated with zero balances. Proposed: refuse the reversal while the rep is inactive (reactivate first). This is a rule not stated in R1, so it needs the owner's confirmation; the alternative is to allow it and leave a balance on an inactive rep.
4. **"Original poster" for (5).** A write-off / offset is posted by the approval of its request, so the poster is the **approver** recorded on the document (`decidedById`). Proposed: the approver of the original cannot reverse it directly; the original **requester** is not additionally barred from a direct reversal (as F1 / D2 bar only the poster). Owner to confirm.
5. **Database hardening found during the assessment (not caused by R1).** The database today accepts a raw `REVERSAL` journal of a field-collection receipt, a deposit or a write-off / offset entry that is not linked from its document (no application route does this; found with a direct test against the engine). Proposed: in migration `…0500`, a commit-time guard that a `REVERSAL` of an `SR_COLLECTION`, `SR_DEPOSIT`, `SR_WRITE_OFF` or `COMMISSION_OFFSET` entry must be referenced by its document's reversal record. Phase 3 office receipts (and other Phase 2–3 documents) have the same pre-existing pattern; proposed to record it as a Phase 6 open item and not change it in Phase 5.


---

## 19. Step 4 (Commission) — implementation points G1–G9 — APPROVED (owner, 17-12-2026)

Step 4 was authorized on `88acf80`. Reviewing M3 against the Phase 3 data before writing code showed points where the plan did not fix the rule exactly. The owner approved **all nine recommendations without change** (17-12-2026) and asked for these clarifications to be recorded:

- **G1 — DECIDED (B):** commission applies **only to goods value after discounts**; VAT, delivery charges and round-off never earn commission. Customer payments allocated to an invoice **cover the goods value first** for the commission calculation: commissionable collected value of an invoice = min(A, N − C).
- **G2 — DECIDED (A):** the base is reduced **only when previously collected commissionable goods value is actually refunded, charged back or reversed**. A return that only reduces outstanding accounts receivable does **not** reduce the base.
- **G2 corrected (owner, 17-12-2026, after the Step 4 G2 audit):** commissionable collected value of an invoice = **max(0, min(A − F, N − C))**, where **F** = the cash refunded by its posted returns (each return's stored `refundAmount`) — **cash refunds only**. An AR-only return changes neither F nor the value; customer account credit from a return beyond the unpaid balance is **not** in F (it lowers the value only through N − C); a cash refund lowers the value exactly once and stays deducted when another collection of the invoice is reversed later; collection reversals keep reducing A. The earlier form min(A, N − C) forgot a refund once a later reversal brought A below N − C. No migration: `refundAmount` is stored on every posted return and never changes.
- **G3 — DECIDED (A):** the rate effective on **each event's date** applies — collection (allocation), return and reversal events alike.
- **G4–G9 — DECIDED:** implemented exactly as proposed below.
- **G8 clarified:** nullable allocation date added by a **forward-only migration**; **every existing allocation row is preserved** unchanged; a legacy row with no date uses its **original collection's date**; every new allocation records its actual allocation date — for an allocation made with its collection, that collection's (business) date; for a later allocation of customer credit, the day it is applied (Asia/Dhaka).

Implementation-conflict review (17-12-2026): **none found.** G1 and G2 together are the single formula max(0, min(A − F, N − C)) per invoice (G2 corrected 17-12-2026); every previously approved decision (invoice-rep attribution B5 / B6 / C1, monthly statements, immutable posted statements, independent approval P5-Q8 / B3, no overlapping rules, D10 restrictions on 1250 / 2300, Step 3 / 3R collection, reversal and offset controls) is unchanged. Where 2300 is reconciled (`db:verify`), approved offset reversals (R1) add back to Commission Payable, as they already do in the ledger.

Notation for one posted invoice: **N** = its net goods value (subtotal − invoice discount, what the ledger books as sales), **G** = its grand total (N + VAT + delivery charge + round-off), **A** = live collections allocated to it (reversed collections removed), **C** = credit of its posted returns, **F** = cash refunded by its posted returns.

| # | Point | Options | Decision |
|---|---|---|---|
| G1 | **What the base counts.** Collections are allocated against the grand total, which includes delivery charge (6xxx Delivery Income), VAT (a liability) and round-off; the plan says "net of discounts (invoice net values)". | **A** Collected amount as allocated, delivery charge / VAT / round-off included. **B** Goods value only, goods first: collected value of an invoice = min(A, N − C); delivery charge, VAT and round-off never earn commission. **C** Proportional: A × N ÷ G. | **B** — commission on sales, never on tax or delivery income; exact once the invoice is paid; no rounding residue |
| G2 | **How a return reduces the base** ("less refunds / AR credits"). A return first reduces what is still unpaid on the invoice; only the rest is refunded or left as customer credit (Phase 3 rule of 16-12-2026). | **A** Reduce the base only by what the return takes back from money already collected (refund, or credit beyond the unpaid balance) — this is what the min(…) in G1 B gives. **B** Deduct every return credit. Example: invoice ৳1,000, ৳500 paid, ৳200 returned to the account, ৳300 paid later: A gives ৳800 (all goods kept were paid); B gives ৳600 (the ৳200 is deducted although it was never collected). | **A** |
| G3 | **Which rate applies.** Rules have effective dates (day level) and may change inside a month. | **A** Each statement line uses the rule in force on the line's date (the allocation, return or reversal date); a clawback therefore uses the rate in force when the clawback event happened. **B** One rate per statement: the rule in force on the month's last day. | **A** |
| G4 | **Statement date, order and period lock.** | Journal dated the **last day of the month**; a statement can be calculated and submitted only after the month has ended (Asia/Dhaka); posting into a locked period is refused, like every other posting (no D8 fallback, which applies to reversals). A rep's statements go in month order: no statement for a month before the rep's latest posted one. Anything dated in an earlier month that no posted statement counted (a back-dated return, a collection reversal, a skipped month) appears in the next statement as a separate **prior-period line** (the clawback of M3); posted statements never change. | as described |
| G5 | **No rule for a date with a non-zero base.** | **A** Calculation refused, naming the rep and the dates without a rule. **B** Rate 0. | **A** |
| G6 | **Who manages rules.** The plan names the endpoint but no permission. | **A** `sr:EDIT` (as reps, areas and assignments), every change audited; a rule used by a posted statement is never edited, only ended (`effectiveTo` set once, not before the last date it was used for) and replaced. **B** `sr:APPROVE` and `accounting:APPROVE`. | **A** — the statement's independent approval (B3) stays the financial control |
| G7 | **Calculate and submit; payment.** | Calculate / recalculate / submit: `sr:POST` (as write-off and offset requests); the submitter is the maker; approval by another user holding `sr:APPROVE` and `accounting:APPROVE` posts the figures as submitted (application and database, `dms_may_decide` unchanged — it already covers `COMMISSION_STATEMENT`). A rejected statement returns to draft for recalculation. Payment: `sr:POST`, part payments allowed, never above the rep's Commission Payable (checked in the database), money account under the overdraw policy, period lock. **Reversal of a posted commission payment is not in the plan** and is not implemented in Step 4 (recorded as an open item for the owner). **Built in Step 10a (OD-36, OD-38, OD-39; docs/PHASE5_STEP10A_PLAN.md).** | as described |
| G8 | **Allocation date (technical, needed for "allocated in the month").** Phase 3 allocation rows have no date: an allocation of customer credit made later carries no record of when it was made. | New nullable column on `sales_payment_allocations` in a new migration: set for every new allocation (the collection's date; the day of applying for a later credit allocation). Existing rows are **not changed** (they are immutable); an empty date means the collection's date, which is exact for every allocation made with its collection. Phase 3 behaviour unchanged. | as described |
| G9 | **Rounding.** | Each line: base × rate ÷ 100, rounded half up to ৳0.01; statement amount = Σ lines. | as described |

**Database impact:** forward-only migrations after `20261220000500` — rule constraints (no overlap per rep / per type default, rate ≥ 0, used rules not edited); statements (one per rep and month, posted immutable, maker ≠ checker); statement lines and the collection / return / reversal events each statement counted (each event counted by at most one posted statement), so `db:verify` can recompute every posted statement exactly; commission payments; the allocation date of G8. Existing migrations, rows and Phase 1–4 behaviour unchanged. The §4.1 worked example gives the stated figures under every option.

**Not affected by these points:** NET_COLLECTED_SALES basis, invoice-rep attribution (B5, B6, C1), monthly statements, per-rep and default rates with no overlap, immutable posted statements, clawback in the next statement, independent approval (P5-Q8, B3), the 1250 / 2300 restrictions (D10) and the Step 3 / 3R offset workflows.

### 19.1 Step 4 as built (17-12-2026) — for the owner's review

Implemented exactly as §19 G1–G9 and M3; migration `20261220000600_phase5_commission` (docs/DATABASE.md §12). Points where the approved text left a detail open, decided only as far as needed to implement it and reported for review (no business rule changed):

1. **Negative and zero statements.** A month whose clawbacks exceed new commission gives a negative statement; it posts the mirror journal (Dr 2300 (rep) / Cr 6800), which may leave the rep's Commission Payable below zero (the rep owes it; later commission nets it). Payments and commission offsets still require a positive balance. A zero statement posts with no journal.
2. **Rule added after a statement.** A rep's own rule may not be added over dates that a submitted or posted statement of that rep already calculated with another rule (otherwise "the rule in force on each date" would change after approval). A draft calculated before a rule change is refused at submission until it is recalculated.
3. **"Used" rule.** A rule counts as used once any statement line refers to it (a draft included), so it is then only ended.
4. **Collections allocated later.** An allocation made by a back-dated collection carries the collection's date; a later allocation of customer credit carries the day it is applied (G8).
5. **Rep type change.** Default-rule resolution follows the rep's current type; a type change after statements were posted does not change any posted line (rule and rate are stored on each line).
6. **Truncate protection.** `dms_no_truncate` is added now on the five commission tables (the Step 3 tables got it in Step 9: `20261222000400_phase5_no_truncate`, OD-35).
7. **Legacy table.** The Phase 1 `commissions` table stays unused and unchanged.
8. **Target freeze** after a posted statement belongs to the Targets step and is not built here.
9. **`db:verify` fixture.** The new reconciliation reports any 2300 line outside the commission documents; the Step 3R `db:verify` test therefore earns its commission through a real posted statement instead of a plain test journal (the test is not weakened).
10. **Step numbering.** The owner's authorization names Step 5 "Employee and Salary" and Step 6 "Remaining Phase 5 scope"; §15 numbers Targets as Step 5 and Staff / salary as Step 6. Nothing in Step 4 depends on it; the owner's numbering will be followed once confirmed.

Open items: reversal of a posted commission payment (G7, not in the plan) — **built in Step 10a, OD-36**; the Phase 2–3 raw-reversal gap (Phase 6, unchanged).

## 20. Step 5 (Targets) as built (17-12-2026) — APPROVED (owner, 18-12-2026, commit `48930cb`)

Implemented as docs/PHASE5_STEP5_PLAN.md (revision 2) with owner decisions T1–T15 and U1–U5 (17-12-2026); migration `20261220000700_phase5_targets` (docs/DATABASE.md §12). This resolves §19.1 item 8 (target freeze, now built) and item 10 (step numbering: Step 5 = Targets, as authorized).

- **Freeze (T4, T5).** A target is frozen once the rep's commission statement for its month is POSTED. The database checks it on every insert and update, and again at commit (deferred constraint trigger). Both checks share-lock the statement row, so a statement approval and a target change never cross unseen. Draft, submitted and rejected statements do not freeze. A refused edit of a frozen target writes no audit entry (T14).
- **No delete (T5).** Targets are never deleted (database guard and `dms_no_truncate`); a target is set to zero instead.
- **Achievement (T1, T2, B8, U1, U2).** Achievement is computed from posted documents on their own dates and is never stored. A reversal or return counts in its own month, and completed months stay unchanged. Negative figures and percentages are shown as they are.
- **T13 compatibility.** The Step 4 commission queries moved to `src/server/modules/sr/posted-activity.ts`; the SQL text is byte-identical. Commission results were compared before and after on every commission test fixture (35 normalized `computeStatement` outputs over 40 tests: commissionable value, G2 cash refunds, collection reversals, return events, event-date rates, half-up rounding, posted statements). They are identical. Step 4 behaviour is unchanged.
- **Concurrent edits.** An edit carries the version it was read at; a change made meanwhile by another user is refused ("changed by someone else"). Two creates for the same rep and month: one wins and the other gets "already exists".
- **List size.** The list and CSV return every rep × month row of the requested range (at most 24 months, U5) without paging. Totals cover all rows.

Open items (unchanged): reversal of a posted commission payment (G7) — **built in Step 10a, OD-36**; the Phase 2–3 raw-reversal gap (Phase 6). Customer refunds made by journal voucher are not seen by commission or targets: as in Step 4, only return documents count (limitation explicitly accepted by the owner, 18-12-2026). The dashboard widget is Step 9 (T12).

---

## 21. Phase 5 as built (22-12-2026)

All modules in scope (M1 – M7, M10) are built. Every decision with its code and tests: docs/PHASE5_STEP10_PLAN.md §11.5. 20 migrations (43 in all), 58 `db:verify` checks.

**Different from, or added to, this plan — each approved by the owner:**

| Point | As built | Where |
|---|---|---|
| Salary account | New 2410 Salaries Payable (Payroll); 2400 untouched | S1, §1.4b |
| Write-off and offset | Can be reversed by a separate document (Step 3R) | R1, §18 |
| Commission base | max(0, min(A − F, N − C)) | G2, §19 |
| Commission payment | Can be reversed (Step 10a) | OD-36, OD-38, OD-39 |
| Truncate protection | Six Step 3 tables got it in Step 9, not Step 3 | OD-35 |
| §10 point 5 | `db:verify` checks people and approvals; that they held the permission at that time is enforced when the row is written | docs/PHASE5_STEP9_PLAN.md §3 |
| §10 point 2 | "Within the balance at posting" is enforced at each commit; `db:verify` checks today's balance | the same |
| Six indexes for document lines | Added in Step 8 | OD-31 |
| Client address | Taken from the right of `X-Forwarded-For` (`TRUSTED_PROXY_HOPS`) | OD-17 |
| Opt-out | Checked again just before sending | OD-32 |
| Editors of a salary sheet | Recorded only with the write key (Step 10c) | OD-40 |

**Acceptance criteria (§16):** 1 – 11 are met. 12: nothing Critical or High is open; the limits of §9.2 stay open for Phase 6. 13: the PR stays Draft until the owner approves the merge.
