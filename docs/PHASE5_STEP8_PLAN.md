# Phase 5 Step 8 — Reports menu, XLSX, server-side PDF (M5): library audit and plan

> **Status:** APPROVED 22-12-2026 — the owner accepted OD-25 – OD-30 as recommended and authorized 8a ("Accept OD, start 8a"). **8a (`0977f87`, §11) approved 22-12-2026** ("Approve 8a, start 8b"); **8b (`308a831`, §12) approved 22-12-2026** ("Approve 8b, start 8c"); **8c (`8ba2eb7`, §13) approved 22-12-2026** ("Approve 8c, start 8d"); **8d (`db64e44`, `b1c6882`, §14) approved 22-12-2026 with OD-31 (a)** ("Approve 8d and OD-31"); **OD-31 (`a023c38`, §15) approved 22-12-2026** ("Approve, plan Step 9"). Step 8 is complete. Plan written at `4e48aff`.
>
> **Parent plan:** `docs/PHASE5_PLAN.md` §4 M5, P5-Q11, P5-Q13, §15 row 8. Tags: **[P5-Q·]** = owner approved; **[RECOMMENDED]** = a technical way of carrying out an approved item; **[OWNER DECISION OD-·]** = §9.

---

## 1. Scope

From the approved M5:

1. **Library audit first** (P5-Q13): §2. The owner chooses before anything is installed.
2. **Reports menu** (P5-Q11): one catalogue at `/reports`, showing only what the user may see. Phase 3 registers and Phase 4 statements stay where they are and are linked.
3. **One report service** for screen, CSV, XLSX, PDF and print.
4. **The approved reports** (§4).
5. **Exports:** the screen's figures, a header, totals, values never formulas, caps, every export audited.
6. **Bangla in PDF** with correct conjuncts.
7. **Payslip PDF** (S14).

**Out of scope:** the menu's visibility and the dashboard widget (Step 9: `DELIVERED_PHASE` stays 4, `/reports` is reached by URL); scheduled or e-mailed reports; attachments (Phase 6); any change to an accounting rule.

---

## 2. Library audit (22-12-2026)

Each candidate was installed **outside the repository** in an empty scratch project with install scripts switched off, then checked with `npm audit`. "Packages" is the whole tree.

### 2.1 XLSX writers

| Candidate | Version (last registry change) | Licence | Packages / size | Install scripts | `npm audit` | Verdict |
|---|---|---|---|---|---|---|
| **write-excel-file** | 4.1.21 (12-2026) | MIT | 39 / 16 MB | none | 0 | **Recommended** |
| exceljs (named in ARCHITECTURE.md) | 4.4.0 (12-2024) | MIT | 193 / 53 MB | none | **2 high, 1 moderate** | Rejected |
| xlsx (SheetJS on npm) | 0.18.5 | Apache-2.0 | 9 / 15 MB | none | **1 high** | Rejected |
| Own writer on `fflate` | — | — | 0 new (`fflate` is already in our tree) | — | — | Fallback: safe, but our own code to maintain |

**Checked for write-excel-file:**
- Text `=HYPERLINK("http://x","y")` is stored as a plain string cell, not a formula. Numbers are real number cells with a format, and Bangla text is kept.
- 10,000 rows × 12 columns took about 0.5 s and 127 MB of process memory.
- It is the counterpart of `read-excel-file`, which the import already uses.

### 2.2 PDF

| Candidate | Version (last registry change) | Licence | Packages / size | Install scripts | `npm audit` | Verdict |
|---|---|---|---|---|---|---|
| **pdfkit** | 0.21.0 (11-2026) | MIT | 12 / 12 MB | none | 0 | **Recommended** |
| pdfmake | 0.3.16 (12-2026) | MIT | 16 / 24 MB | none | 0 | Built on pdfkit; adds a layer we do not need |
| @react-pdf/renderer | 4.9.2 (11-2026) | MIT | 57 / 27 MB | none | 0 | Built on pdfkit; larger |
| jspdf | 4.2.1 (03-2026) | MIT | 23 / 59 MB | **1** | 0 | Rejected: size, install script |
| pdf-lib | 1.17.1 (05-2022) | MIT | 5 / 26 MB | none | 0 | Rejected: no release since 2022 |
| puppeteer-core | 26.3.0 (12-2026) | Apache-2.0 | 25 / 34 MB **plus a Chrome installation** | none | 0 | Rejected: a browser on the production server |

Only pdfkit was tested for Bangla; the others were ruled out before that point.

### 2.3 Bangla test with pdfkit

Five lines of synthetic names (among them কৃষ্ণ, শ্রেষ্ঠ, ক্ষুদ্র, উজ্জ্বল, মেসার্স চৌধুরী ট্রেডার্স, ব্রাহ্মণবাড়িয়া, দুগ্ধজাত, স্ত্রী, ত্র্যম্বক, র‍্যাব, বঙ্গবন্ধু) were drawn with pdfkit and compared **by eye** with Chromium drawing the same font.

| Font (OFL 1.1) | Conjuncts and vowel signs | Latin letters and digits | ৳ | Size |
|---|---|---|---|---|
| **Hind Siliguri** Regular + Bold | Same as Chromium | **Included** | Yes | 250 + 288 KB |
| Noto Sans Bengali Regular + Bold | Same as Chromium | **Missing**: a second font and text splitting would be needed | Yes | 143 + 145 KB, plus Noto Sans |

- 5,000 rows × 8 columns with Bangla took about 0.9 s and gave a 275 KB file; only the used glyphs are embedded.
- **Limit found:** the page looks right, but Bangla **copied or searched** in the PDF can come out in visual order (`স্টোর` → `েস্টার`). Printing and reading are not affected. Data that must be copied belongs in XLSX or CSV.

---

## 3. What exists today

| Item | State |
|---|---|
| Phase 3 registers | `/sales/registers`: sales, collections, returns, gross profit by invoice; at most 5,000 rows; CSV |
| Phase 4 statements | `/accounting/statements`: 11 statements and registers; CSV audited |
| Salary reports | `/salary/reports`; CSV audited; payslip and sheet print in the browser |
| Ready functions | Customer due list and ageing, supplier statement, SR statements, target achievement, commission statements, delivery log |
| Missing | Supplier dues with ageing; everything grouped by product, category, brand, area; stock movement summary; slow-moving; purchases by supplier / product |
| Permissions | `reports` VIEW / EXPORT / PRINT: Admin, Accountant, Manager, Sales Manager. The SR and Data Entry roles have none |
| Unaudited CSV exports | Nine from Phases 2–3: sales, registers, collections, pending orders, customers, customer ledger, due list, SR list, stock |

**Security gap found while planning:** the CSV escaping (`csvCell`) lets through a text that starts with `-` and a digit, for example `-2+3+cmd|x`, which a spreadsheet would read as a formula. Step 8a fixes it: such a cell stays unescaped only if it is a plain number. Tests are added.

---

## 4. Reports

Every report needs `reports:VIEW` **and** the view permission in the last column (Phase 5 plan §8). **Net sales** = line total − share of the invoice discount, without VAT, delivery charge and round-off, as in the Phase 3 gross profit register. Posted documents only.

| Group | Report | Filters | Also needs |
|---|---|---|---|
| Sales | Net sales by product, category, brand, customer, SR/DSR, area or channel: quantity (product only), sales, returns, net; optional comparison with the previous period of equal length or the same period last year | dates, channel, rep, area, category, brand | `sales` |
| Collections | By SR/DSR; by money account; field collections against deposits per rep | dates, rep, account | `sales`; `sr` for field cash |
| Receivables | Due list and ageing, also grouped by SR/DSR and area; same buckets as today (0–30, 31–60, 61–90, 90+) | as-of date, rep, area | `customers` |
| Profit | Gross profit by product, category, customer, SR/DSR | dates | `sales` |
| Stock | Summary with value; movement summary (opening, in by type, out by type, closing); slow / non-moving; reorder list | date or range, category, brand | `stock` |
| Purchases | By supplier and by product: quantity, purchases, returns, net | dates, supplier, category | `purchases` |
| Suppliers | Dues and ageing, same buckets by purchase date | as-of date | `suppliers` |
| SR/DSR | Receivable balances and statement; deposits; shortages and write-offs; offsets | dates, rep | `sr` |
| Commission | Statements by month and rep | months, rep, status | `sr` |
| Targets | Target achievement (existing function) | months, rep, area | `sr` |
| Messaging | Delivery log (existing function; recipients masked, no text) | dates, event, channel, status | `messaging` |
| Linked | Phase 3 registers, Phase 4 statements, salary reports | as today | as today |

**Figures must agree (tests):**
- Each sales grouping has the same total for the same filters, equal to the sales and returns documents.
- Receivables total = AR ledger; supplier dues total = AP ledger; stock value = Inventory ledger; SR balances = SR Receivable ledger.
- Movement summary: opening + in − out = closing.
- Gross profit by product, category, customer and rep give one total.

---

## 5. Design

- **Report definition:** key, title, group, permissions, filter schema, columns (text / quantity / money / date / percent) and one `run()` that returns rows and totals. All five outputs read that one result, so they cannot differ. Existing functions are called, not copied. Grouping and sums are done in SQL or with decimals, never floats.
- **Routes:** `/reports` (catalogue), `/reports/{key}`, print layout `/reports/{key}/print`; `GET /api/v1/reports/{key}?format=json|csv|xlsx|pdf`.
- **Header on every output:** company, report, filters in words, generated by, date and time (Asia/Dhaka). PDF: A4, repeated column heads, "Page x of y".
- **Permissions:** screen `reports:VIEW`; CSV, XLSX and PDF `reports:EXPORT`; print `reports:PRINT`; always with the module's permission. SR self-service accounts are refused; their own data stays in their own menus.
- **Salary:** only `salary` rights open salary reports and payslips. The general reports show no employee pay.
- **XLSX:** money and quantity are number cells with a format; everything else is text. A value whose digits would not survive as an Excel number (more than 15) is written as text.
- **PDF:** built from the data, never from HTML; long text is cut to the column with "…".
- **Files are never stored on the server.** Answers carry `no-store`.
- **Audit:** every export writes `EXPORT` with report, format, filters and row count, never the data. This includes the nine older CSV exports (§3), because M5 says "every export audited".
- **Existing exports:** Phase 3 registers, Phase 4 statements and salary reports gain XLSX and PDF through the same writers; their CSV layout does not change.
- **Payslip PDF:** same permission and content as today's payslip page.

**Database:** no migration expected. If a slow report needs an index, work stops and the owner is asked.

---

## 6. Sub-steps (each: tests, docs, push, green CI, **owner review before the next**)

| Step | Content |
|---|---|
| **8a** | The approved libraries (exact versions) and font with its licence; audit recorded in DEVELOPMENT.md; CSV, XLSX and PDF writers; the CSV escaping fix; report service, catalogue and report page; sales reports as the first group; audit for the nine older exports |
| **8b** | Collections, receivables, profit, stock, purchases, supplier dues |
| **8c** | SR/DSR, commission, targets, delivery log; XLSX / PDF for registers, statements and salary reports; payslip PDF |
| **8d** | E2E, reconciliation and speed check on a large synthetic scratch database, endpoint walk, security scan, final docs |

---

## 7. Tests

- **Figures:** hand-calculated fixtures per report (discounts, partial and damaged returns, reversed documents, back-dated posting, month edges in Asia/Dhaka) and the agreements of §4.
- **Same figures everywhere:** the XLSX is read back and compared with the screen data; the PDF's numbers are compared through text extraction.
- **Injection:** names starting with `= + - @`, tab and line break, in CSV and XLSX.
- **Bangla:** the shaped glyphs of the names in §2.3 are compared with a fixed expected list, so a library update cannot break conjuncts unnoticed.
- **Rights:** each role on every report and format; Manager and Sales Manager see no salary data; SR refused.
- **Caps and audit:** refusal above a cap; one audit entry per export.
- **E2E:** catalogue per role; run a report; download CSV, XLSX and PDF; print page.

---

## 8. Risks

| Risk | Control |
|---|---|
| A report disagrees with the ledger | One query layer; reconciliation tests |
| Salary data leaks through a new report | Permission on each report; endpoint walk as Manager and Sales Manager |
| Large exports slow the server | Caps (OD-29); speed check in 8d |
| A library later gets an advisory | Exact versions; `npm audit` before each push, as today |
| Reports differ from the Phase 3 gross profit register | OD-27, explained on the page |

---

## 9. Owner decisions — ALL DECIDED as recommended (22-12-2026)

| # | Question | Options | Recommended |
|---|---|---|---|
| **OD-25** | Libraries | (a) **write-excel-file 4.1.21 + pdfkit 0.21.0**. (b) pdfkit, and our own XLSX writer: no new XLSX package, more own code | **(a)** |
| **OD-26** | PDF font | (a) **Hind Siliguri**: one font for Bangla, English and ৳. (b) Noto Sans Bengali + Noto Sans: two fonts, text split by script | **(a)** |
| **OD-27** | In which period does a **sales return** count (sales and profit reports)? | (a) **The return's own date**, as in Profit & Loss and the target report. (b) The invoice's period, as in the Phase 3 gross profit register | **(a)**; the register stays as it is and a note on the page explains the difference |
| **OD-28** | **Area** in sales reports. An invoice does not store its area | (a) **The customer's area today**: moving a customer also moves past sales in the report. (b) Store the area on new invoices: needs a migration, and old invoices stay without one | **(a)**, with a note on the page |
| **OD-29** | Limits. Above a limit the export is **refused with a message**, never cut silently | (a) **24 months; CSV / XLSX 10,000 rows; PDF and print 2,000 rows**. (b) Other numbers | **(a)**; 24 months is already the salary and target limit |
| **OD-30** | **Slow / non-moving stock**: no definition is approved | (a) Products with stock on hand and **no sale in the last N days** (N is a filter, default **90**); "non-moving" = never sold. (b) Another rule | **(a)** |

---

## 10. Declarations

- At planning time no code, dependency, font or migration was added; the audit ran only in a scratch folder.
- The repository stays public, PR #4 stays Draft, no merge, no push to `main`.
- Step 8a did not start before the owner answered §9.

---

## 11. Implementation record — 8a (22-12-2026)

No migration. No change to an accounting rule.

**Delivered (§6 row 8a):**
- **Dependencies (OD-25):** `write-excel-file` 4.1.21 and `pdfkit` 0.21.0, exact versions. 48 packages in the lock file are new, all MIT, Apache-2.0, BSD-3-Clause or BlueOak-1.0.0; none has an install script. One existing development package moved with them (`@isaacs/nonrecursive-glob-match` 1.1.0 → 1.1.9). pdfkit ships no types; `src/types/pdfkit.d.ts` declares the part used, so no `@types` package was added.
- **Font (OD-26):** `assets/fonts/hind-siliguri/` with its OFL licence.
- **Writers** (`src/server/reports/`): CSV, XLSX, PDF from one table object.
- **Report service** (`src/server/modules/reports/`): one definition per report; screen, API, files and print read the same result.
- **Screens:** `/reports` (catalogue), `/reports/{key}` (100 rows a page, totals over all rows), `/reports/{key}/print`. API: `GET /api/v1/reports/{key}?format=json|csv|xlsx|pdf`. The menu item stays hidden until Step 9.
- **Seven sales reports:** by product, category, brand, customer, SR/DSR, area, channel; filters and comparison with the previous period or the same period last year.
- **CSV escaping fix:** a text such as `-2+3+cmd|x` is now neutralised in every CSV of the application.
- **Audit of the nine older CSV exports** (entity `Report`; filters and row count, no data).

**Defect found by the tests and fixed before commit:** one very long name squeezed short PDF columns, so a code could be cut. Now only long columns give way.

**Interpretations made while building (reported for review):**
1. **A reversed invoice is not counted at all**, as in the Phase 3 registers. If it was reversed in a later month, Profit & Loss shows the sale in the first month and the reversal in the later one, so those two months can differ from the report.
2. **The limit of OD-29 also applies to the nine older exports.** Until now sales and collections were cut at 10,000 rows and the registers at 5,000, without a word in the file. Now up to 10,000 rows are exported and more is refused with a message.
3. **Print is not audited**; Excel, PDF and CSV are. Printing uses the browser and creates no file on our side, as with today's print pages.
4. **Quantities have no total** in the product report, because pieces and kilograms cannot be added.
5. **Files are built in memory, not streamed.** M5 asked for streaming of large exports; the limits keep every file small (§2: 10,000 rows took about 0.5 s).

**Tests (synthetic data only):**
- `tests/unit/report-writers.test.ts` (8): formula starts in CSV and XLSX, XLSX read back, PDF text read back, page heads and numbers, cut names, digits beyond Excel's precision, **recorded glyphs of the Bangla conjuncts** in both weights.
- `tests/integration/phase5-reports-sales.test.ts` (9): hand-worked figures; seven groupings with one total, equal to the documents and the ledger; return in its own month; comparison; roles and formats; limits; audit of all exports.
- `tests/e2e/phase5zzz-reports.spec.ts` (3): production build, downloads, print page, roles. (Brought forward from 8d, because fonts and libraries must be proven in the built application.)
- The endpoint walk now also calls every report as Manager, Sales Manager and an accounting role.

**Results (22-12-2026):**
- `tsc --noEmit` and `eslint .` clean; `next build` OK; `npm audit` 0 vulnerabilities.
- vitest **816 / 816** (74 files); E2E **76 / 76**.
- `db:verify` **49 / 49** on the E2E database; `db:check-migrations` 38 in order, existing unchanged.

---

## 12. Implementation record — 8b (22-12-2026)

No migration, no new dependency, no change to an accounting rule.

**Delivered (§6 row 8b): 17 reports**, all through the 8a service, so each has screen, Excel, PDF, CSV and print, the same rights, limits and audit.

| Group | Reports | Filters |
|---|---|---|
| Collections | by SR/DSR; by account; field collections and deposits | dates, rep, account |
| Receivables | with ageing by customer, by SR/DSR, by area | as-at date, rep, area |
| Gross profit | by product, category, customer, SR/DSR | dates, channel, rep, area, category, brand |
| Stock | summary; movement summary; slow and non-moving; reorder list | date or dates, days, category, brand |
| Purchases | by supplier; by product | dates, supplier, category |
| Suppliers | dues and ageing | as-at date |

**Defect of Phase 3 found and fixed — ageing on a past date.** The due list (`/customers/dues`) with an earlier "as of" date took the balance of that day but subtracted payments and returns made *later* from the invoices. The difference appeared under "Opening / other". `saleDues` and `purchaseDues` now count a payment, return or reversal only from its own date (`src/server/posting/as-of.ts`). Balances were always right, and figures as of today are unchanged; only the ageing columns of past dates change.

**Interpretations made while building (reported for review):**
1. **SR/DSR in receivables is the customer's SR/DSR today**, as with area (OD-28), so the whole balance has one owner and the total equals the AR ledger. The filter on the older due list goes by the invoice's SR/DSR instead; it is unchanged.
2. **Collections leave out reversed receipts**, as the collections register does, and do not take off refunds of sales returns. The field cash report follows the ledger: a reversal counts on its own date.
3. **Goods returned damaged stay a cost** in gross profit, as in the Phase 3 register. Losses and damage found in the warehouse are only in Profit & Loss.
4. **Purchases = the supplier's charge for the goods after discounts**, without extra costs such as transport. The report by supplier shows the number of purchases instead of a quantity, because units are mixed.
5. **"Never sold" has no waiting time** (OD-30): goods received yesterday and not sold yet are listed; the "Last received" column shows it.
6. **Movement summary:** kinds of movement with nothing in the period have no column. A reversal shows under Adjusted in / out, as in the movements ledger.
7. **Gross profit has more filters than §4 planned** (channel, rep, area, category, brand), the same as the sales reports.

**Tests (synthetic data only):**
- `tests/integration/phase5-reports-balances.test.ts` (13): one worked story with discounts, damaged and normal returns, reversed invoice and collection, field cash, a supplier return and a landed cost. Every report against hand-worked figures; AR, AP, Inventory and SR Receivable against the ledger, **today and on past days**; every report × six roles; every report as Excel and PDF with its audit entry.
- E2E R4: all 24 reports open on the production build and give Excel and PDF; the receivables total equals the due list page.
- `accounting-period.test.ts`: two concurrency tests waited a fixed 100 ms for the first transaction and failed once on a busy machine. They now wait for the transaction itself; what they check is unchanged.

**Results (22-12-2026):**
- `tsc --noEmit` and `eslint .` clean; `next build` OK; `npm audit` 0 vulnerabilities.
- vitest **829 / 829** (75 files); E2E **77 / 77**.
- `db:verify` **49 / 49** on the E2E database; `db:check-migrations` 38 in order, existing unchanged.

---

## 13. Implementation record — 8c (22-12-2026)

No migration, no new dependency, no change to an accounting rule.

**Delivered (§6 row 8c):**
- **8 more reports** through the 8a service (32 in all): SR/DSR balances; SR/DSR statement; deposits; shortage write-offs; commission offsets; commission statements; target achievement; message delivery log. All but the last need `sr:VIEW`; the delivery log needs `messaging:VIEW`.
- **Excel and PDF for the older reports**, next to their CSV: 4 sales registers, 11 financial statements and registers, 5 salary reports. The two files are made from the CSV's own rows (`src/server/reports/from-cells.ts`), so the three cannot differ. CSV layout, permissions and salary masking are unchanged.
- **Payslip PDF** (`GET /api/v1/salary/payslips/{lineId}?format=pdf`, button on the payslip page): same permission (`salary:VIEW`) and content as the page; audited without amounts; not stored.
- The writers can print a second table under the first (salary structures; non-payroll documents of 6100) and bold subtotals.

**Interpretations made while building (reported for review):**
1. **OD-29 now also covers the CSV of statements and salary reports**: more than 10,000 rows is refused (they had no limit). Their screens and date ranges are unchanged, so statements still take up to five years.
2. **The list of non-payroll documents in the 6100 report was cut at 2,000 without a word.** The screen now says so, and a file has all of them or is refused.
3. **Deposits, write-offs and offsets:** a reversed document is listed but not counted, as in the registers. The balances, the statement and the field cash report follow the ledger, where the reversal counts on its own date.
4. **Requests that wait for approval or were refused** are not in the write-off and offset reports.
5. **The total of commission statements covers every status shown**, drafts included; the status filter gives posted ones alone. Default: the last twelve months.
6. **Area in target achievement is the SR/DSR's own area**, as on the target page, not the customers' area.
7. **The payslip PDF needs only `salary:VIEW`**, because that right already allows printing the same page (S14).
8. **The audit entry of a statement export** now also has format and row count, as M5 asks.

**Tests (synthetic data only):**
- `tests/integration/phase5-reports-sr.test.ts` (9): a worked story with reversed deposit and write-off, offset, posted and draft commission, target; balances against ledgers 1250 and 2300 on three days; delivery log masked, Dhaka day edge, 2,001 and 10,001 rows refused; the registers and all eleven statements: Excel figures equal the CSV's, figures present in the PDF, rights and audit.
- `tests/integration/phase5-reports-salary-files.test.ts` (5): the same for the five salary reports; payslip PDF content, rights, audit; masked ledger in Excel names no employee.
- `phase5-reports-balances.test.ts`: every report × six roles now covers 32 reports.
- E2E R4 (all 32 reports) and new R5 (downloads from the older pages, payslip PDF).

**Results (22-12-2026):**
- `tsc --noEmit` and `eslint .` clean; `next build` OK; `npm audit` 0 vulnerabilities.
- vitest **843 / 843** (77 files); E2E **78 / 78**.
- `db:verify` **49 / 49** on the E2E database; `db:check-migrations` 38 in order, existing unchanged.

---

## 14. Implementation record — 8d (22-12-2026)

No new report, no migration, no new dependency, no change to an accounting rule. One defect of posting found and fixed (below).

**1. Reconciliation on two years of synthetic trading.** `npm run test:scale` (new, `tests/scale/`, own configuration, not part of `npm test` or CI: it takes about 20 minutes). It builds a scratch database **through the application's own services**, so every rule and database guard applies: 11,712 invoices, 7,403 receipts, 72,513 journal lines, 47,042 stock movements, 480 customers, 480 products and 8 SR/DSR, from 01-01-2025 to 15-12-2026. Then, with separate SQL on the journal lines:
- three periods (the whole two years, eight months across a year end, one month): all 7 sales, 4 gross profit, 2 collection and 2 purchase reports, stock movements and field cash equal the ledger;
- three days: receivables by customer, SR/DSR and area = AR; supplier dues = AP; stock summary = Inventory; SR/DSR balances = 1250 and 2300;
- all 49 ledger checks pass.
- Salary reports are not in this data; their agreement with the ledger is tested in Step 6e and 8c.

**2. Speed** (4 cores, database on the same machine). Limits in the test: 5 s for a screen, 15 s for a file.

| Slowest answers over the two years | Time |
|---|---|
| Gross profit by customer or product, PDF | 2.0 – 2.1 s |
| Gross profit, screen | 1.1 – 1.3 s |
| Cashbook of a bank account, PDF | 1.4 s |
| Receivables by customer, PDF | 0.8 s |
| General ledger of Accounts Receivable, screen (all rows, 6.4 MB) | 0.5 s |
| Every other report and file | under 1 s |
| Creating and posting an invoice with payment (median) | about 0.17 s |
| `db:verify`, 49 checks | 3.0 s |

The message delivery log was empty in this data, so it was not measured at this size.

Files above OD-29's limits were refused with the message; a register of 5,728 invoices came out complete.

**3. Defect found and fixed — two postings could block each other (since Phase 2/3).** While building the data side by side, PostgreSQL stopped some postings with *deadlock detected*. Nothing wrong was ever saved (the whole posting is undone), but the user got "An unexpected error occurred" and had to post again. Example: an invoice with payment and a collection in the same second. docs/PHASE1_PLAN.md and docs/DATABASE.md already promised a retry; it had never been built.
- *Lock order:* the journal number is now always the last number taken (`lockSequence`); payments lock the money account and supplier `FOR NO KEY UPDATE`, which still puts two payments one after the other but no longer stops a receipt that only refers to the account.
- *Retry:* `withTx` runs a transaction again (at most 4 times) when PostgreSQL ended it for a deadlock or serialization failure, and for nothing else. All 143 uses were checked: none changes anything outside the transaction that a second run would spoil.
- Missing sequences are created only when one is missing, instead of being checked at every posting.
- `tests/integration/posting-concurrency.test.ts` (2) fails on the old code and passes now; numbers stay without gaps.

**4. Endpoint walks**
- `tests/integration/endpoint-refusals.test.ts` (3, new), over every route found in the file tree: **without a session** all methods of all routes refuse, except sign-in and the health check; **without any permission** only the own account, own notifications and the company logo answer; **an SR self-service account** gets only the routes that opted in, and no report or export file.
- `phase5-salary-endpoint-walk.test.ts` now also reads the **contents of the Excel and PDF files**: no salary identity or document for Manager, Sales Manager and the accounting role.

**5. Security scan of Step 8** (`4570860..HEAD`): table *Step 8 security notes* in DEVELOPMENT.md. Nothing open.

**6. OD-31 — DECIDED (a), 22-12-2026; carried out in §15.** These columns are looked up often and have no index: `sale_items.saleId`, `purchase_items.purchaseId`, `sales_payment_allocations.saleId`, `sales_returns.saleId`, `sales_return_items.returnId`, `stock_movements.journalEntryId`. Measured on the data above: creating and posting an invoice takes about 170 ms, and about 140 ms with the indexes. The cost of the missing indexes grows with the number of documents.
- (a) **One forward-only migration that only adds these indexes** (no data, no rule changes), as a small step of its own. **[RECOMMENDED]**
- (b) Leave it and measure again in Phase 6.

**Results (22-12-2026):**
- `tsc --noEmit` and `eslint .` clean; `next build` OK; `npm audit` 0 vulnerabilities; secret scan clean.
- vitest **848 / 848** (79 files); scale test **53 / 53**; E2E **78 / 78**.
- `db:verify` **49 / 49** on the E2E and scale databases; `db:check-migrations` 38 in order, existing unchanged.

---

## 15. OD-31 — indexes for document lines (22-12-2026)

Migration `20261222000300_phase5_document_indexes`: six indexes, exactly the columns of §14 point 6, and nothing else. No table, column, row, rule or trigger changes.

- **Upgrade test** on a scratch copy of the E2E database (since dropped): rows of every table, triggers and functions identical before and after; schema diff empty; `db:verify` 49 / 49.
- **Deployment:** `npm run db:migrate`, as always. Writing to these six tables waits while the indexes are built (well under a second at the size of §14).
- **Test corrected:** the retry test in `posting-concurrency.test.ts` could let the first transaction finish before the second held its lock, so no deadlock arose, and it failed once on a busy machine. Both now wait for each other; what it checks is unchanged.

**Results:** `tsc` and `eslint` clean; `next build` OK; vitest **848 / 848** (79 files); E2E **78 / 78**; `db:verify` 49 / 49; `db:check-migrations` 39 in order, existing unchanged; `npm audit` 0.
