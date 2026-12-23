import "server-only";
import { prisma, Prisma } from "../../db";
import { AppError } from "../../errors";
import { audit } from "../../audit";
import { parseInput } from "../../validate";
import type { AuthContext } from "../../auth/session";
import { SALARY_REPORT_MAX_MONTHS, salaryReportQuerySchema, type SalaryReportQuery } from "@/lib/validation/salary";
import { monthLabel } from "@/lib/salary-calc";
import { monthsBetween, monthStartEnd, shiftMonth } from "@/lib/target-calc";
import { D, dec, moneyStr, type Dec } from "@/lib/money";
import { dbDateToISO, formatDate, isValidISODate, isoToDbDate, monthStartISO, todayISO } from "@/lib/dates";
import { lineSettlement, paidByLine } from "./payments";
import { userNames } from "./structures";
import { SALARY_REPORT_ENTITY } from "./masking";
import type { Meta } from "./shared";
import { assertExportSize, EXPORT_LIMITS } from "../../reports/export-audit";
import { columnsOf, rowOf, type Cells } from "../../reports/from-cells";
import { displayValue, type ReportTable } from "../../reports/types";

/**
 * Phase 5 Step 6e (docs/PHASE5_STEP6E_PLAN.md §5; parent plan §9.1; S12, C5): salary reports. One query per report
 * serves the screen and the CSV. Every figure is derived from sheets, payments, reversals and journal lines at the
 * time of asking — nothing is stored (D14). Callers hold salary:VIEW (CSV: salary:EXPORT); the API and the page check
 * it. A request covers at most 24 months.
 */
export const SALARY_REPORTS = {
  payable: "Salary payable (unpaid)",
  payments: "Payment history",
  "employee-history": "Employee salary history",
  components: "Allowances and deductions",
  "payroll-6100": "6100 payroll vs non-payroll",
} as const;
export type SalaryReportKey = keyof typeof SALARY_REPORTS;
export const isSalaryReport = (k: string): k is SalaryReportKey => k in SALARY_REPORTS;

const iso = (d: Date) => dbDateToISO(d);
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const bad = (field: string, msg: string) => new AppError("VALIDATION_ERROR", msg, { fieldErrors: { [field]: [msg] } });

/** A month range (YYYY-MM): default the twelve months up to the current one; at most 24 months. */
export function monthRange(q: { from?: string; to?: string }) {
  const thisMonth = todayISO().slice(0, 7);
  const to = q.to || thisMonth;
  const from = q.from || monthsBetween(shiftMonth(to, -11), to)[0];
  if (!MONTH.test(from)) throw bad("from", "Enter a month as YYYY-MM");
  if (!MONTH.test(to)) throw bad("to", "Enter a month as YYYY-MM");
  if (from > to) throw bad("to", "To must be on or after From");
  const months = monthsBetween(from, to);
  if (months.length > SALARY_REPORT_MAX_MONTHS) throw bad("to", `Choose at most ${SALARY_REPORT_MAX_MONTHS} months`);
  return { from, to, months, start: `${from}-01`, end: monthStartEnd(to).end };
}

/** A date range (YYYY-MM-DD): default this month to today; at most 24 months. */
export function dateRange(q: { from?: string; to?: string }) {
  const to = q.to || todayISO();
  const from = q.from || monthStartISO(to);
  if (!isValidISODate(from)) throw bad("from", "Enter a valid date");
  if (!isValidISODate(to)) throw bad("to", "Enter a valid date");
  if (from > to) throw bad("to", "To must be on or after From");
  if (monthsBetween(from.slice(0, 7), to.slice(0, 7)).length > SALARY_REPORT_MAX_MONTHS) throw bad("from", `Choose at most ${SALARY_REPORT_MAX_MONTHS} months`);
  return { from, to };
}

const employeeSelect = { id: true, code: true, name: true } as const;

// ───────────────────────────── SR1 Salary payable (unpaid) ─────────────────────────────

/**
 * Unpaid salary as at a date, per employee and month: sheets whose journal date (the month's last day) is on or before
 * the date and that were not reversed by then; payments and payment reversals dated on or before it. Without a month
 * filter the total is checked against the 2410 balance at that date (for the employee, when one is chosen).
 */
export async function payableReport(q: SalaryReportQuery) {
  const asOf = q.asOf || todayISO();
  if (!isValidISODate(asOf)) throw bad("asOf", "Enter a valid date");
  const range = q.from || q.to ? monthRange(q) : null;
  const at = isoToDbDate(asOf);
  const lines = await prisma.salarySheetLine.findMany({
    where: {
      net: { gt: 0 },
      ...(q.employeeId ? { employeeId: q.employeeId } : {}),
      sheet: {
        status: { in: ["POSTED", "REVERSED"] }, periodEnd: { lte: at },
        OR: [{ reversal: null }, { reversal: { date: { gt: at } } }],
        ...(range ? { month: { gte: isoToDbDate(range.start), lte: isoToDbDate(range.end) } } : {}),
      },
    },
    select: { id: true, net: true, employee: { select: employeeSelect }, sheet: { select: { id: true, sheetNo: true, month: true } } },
    orderBy: [{ sheet: { month: "asc" } }, { employee: { code: "asc" } }],
  });
  const ids = lines.map((l) => l.id);
  const settled = ids.length ? await prisma.$queryRaw<{ lineId: string; paid: string; reversed: string }[]>`
    SELECT p."sheetLineId" AS "lineId",
           COALESCE(SUM(p."amount") FILTER (WHERE p."date" <= ${asOf}::date), 0)::text AS paid,
           COALESCE(SUM(p."amount") FILTER (WHERE r."date" <= ${asOf}::date), 0)::text AS reversed
      FROM "salary_payments" p LEFT JOIN "salary_payment_reversals" r ON r."paymentId" = p."id"
     WHERE p."sheetLineId" = ANY(${ids}::text[])
     GROUP BY p."sheetLineId"` : [];
  const byLine = new Map(settled.map((s) => [s.lineId, s]));
  let total = new D(0);
  const rows = lines.map((l) => {
    const s = byLine.get(l.id);
    const paidGross = dec(s?.paid ?? 0), reversed = dec(s?.reversed ?? 0);
    const unpaid = dec(l.net.toString()).minus(paidGross).plus(reversed);
    return {
      lineId: l.id, employee: l.employee, sheetId: l.sheet.id, sheetNo: l.sheet.sheetNo, month: iso(l.sheet.month), monthLabel: monthLabel(iso(l.sheet.month)),
      net: moneyStr(l.net.toString()), paid: moneyStr(paidGross.minus(reversed)), reversed: moneyStr(reversed), unpaid: moneyStr(unpaid), unpaidDec: unpaid,
    };
  }).filter((r) => !r.unpaidDec.isZero()).map(({ unpaidDec, ...r }) => { total = total.plus(unpaidDec); return r; });
  let ledger: string | null = null;
  if (!range) {
    const emp = q.employeeId ? Prisma.sql`AND l."employeeId" = ${q.employeeId}` : Prisma.empty;
    const [b] = await prisma.$queryRaw<{ bal: string }[]>`
      SELECT COALESCE(SUM(l."credit" - l."debit"), 0)::text AS bal
        FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
       WHERE c."systemKey" = 'PAYROLL_PAYABLE' AND l."date" <= ${asOf}::date ${emp}`;
    ledger = moneyStr(b.bal);
  }
  return {
    asOf, from: range?.from ?? null, to: range?.to ?? null, employeeId: q.employeeId ?? null, rows, total: moneyStr(total),
    ledger, reconciles: ledger === null ? null : dec(ledger).equals(total),
  };
}

// ───────────────────────────── SR2 Payment history ─────────────────────────────

/** Payments and payment reversals dated in a range, with recorder and reverser. */
export async function paymentsReport(q: SalaryReportQuery) {
  const r = dateRange(q);
  const range = { gte: isoToDbDate(r.from), lte: isoToDbDate(r.to) };
  const pf: Prisma.SalaryPaymentWhereInput = { ...(q.employeeId ? { employeeId: q.employeeId } : {}), ...(q.moneyAccountId ? { moneyAccountId: q.moneyAccountId } : {}) };
  const include = {
    employee: { select: employeeSelect }, moneyAccount: { select: { id: true, name: true } },
    sheetLine: { select: { sheet: { select: { id: true, sheetNo: true, month: true } } } }, reversal: { select: { reversalNo: true } },
  } as const;
  const [payments, reversals] = await Promise.all([
    prisma.salaryPayment.findMany({ where: { ...pf, date: range }, include, orderBy: [{ date: "asc" }, { paymentNo: "asc" }] }),
    prisma.salaryPaymentReversal.findMany({ where: { date: range, payment: pf }, include: { payment: { include } }, orderBy: [{ date: "asc" }, { reversalNo: "asc" }] }),
  ]);
  const users = await userNames([...payments.map((p) => p.createdById), ...reversals.map((x) => x.createdById)]);
  type P = (typeof payments)[number];
  const base = (p: P) => ({
    paymentId: p.id, paymentNo: p.paymentNo, employee: p.employee, account: p.moneyAccount.name, sheetId: p.sheetLine.sheet.id,
    sheetNo: p.sheetLine.sheet.sheetNo, monthLabel: monthLabel(iso(p.sheetLine.sheet.month)), reference: p.reference,
  });
  const rows = [
    ...payments.map((p) => ({ ...base(p), kind: "PAYMENT" as const, date: iso(p.date), number: p.paymentNo, amount: moneyStr(p.amount.toString()), by: users.get(p.createdById) ?? "", reversalNo: p.reversal?.reversalNo ?? null, reason: null as string | null })),
    ...reversals.map((x) => ({ ...base(x.payment), kind: "REVERSAL" as const, date: iso(x.date), number: x.reversalNo, amount: moneyStr(x.payment.amount.toString()), by: users.get(x.createdById) ?? "", reversalNo: x.reversalNo, reason: x.reason })),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
  const paid = payments.reduce((s, p) => s.plus(dec(p.amount.toString())), new D(0));
  const reversed = reversals.reduce((s, x) => s.plus(dec(x.payment.amount.toString())), new D(0));
  return { from: r.from, to: r.to, rows, paid: moneyStr(paid), reversed: moneyStr(reversed), net: moneyStr(paid.minus(reversed)) };
}

// ───────────────────────────── SR3 Employee salary history ─────────────────────────────

/** One employee's sheets month by month (gross, allowances, deductions, net, paid, reversed, unpaid) and structures. */
export async function employeeHistoryReport(q: SalaryReportQuery) {
  if (!q.employeeId) throw bad("employeeId", "Choose an employee");
  const range = monthRange(q);
  const employee = await prisma.employee.findUnique({ where: { id: q.employeeId }, select: { id: true, code: true, name: true, designation: true, department: true, status: true } });
  if (!employee) throw bad("employeeId", "Choose an employee");
  const between = { gte: isoToDbDate(range.start), lte: isoToDbDate(range.end) };
  const [lines, structures] = await Promise.all([
    prisma.salarySheetLine.findMany({
      where: { employeeId: employee.id, sheet: { month: between, status: { in: ["POSTED", "REVERSED"] } } },
      select: { id: true, gross: true, allowances: true, deductions: true, net: true, sheet: { select: { id: true, sheetNo: true, month: true, status: true } } },
      orderBy: { sheet: { month: "asc" } },
    }),
    prisma.employeeSalaryStructure.findMany({
      where: { employeeId: employee.id, effectiveFrom: { lte: isoToDbDate(range.end) } },
      select: { id: true, effectiveFrom: true, gross: true, note: true, components: { select: { name: true, type: true, amount: true }, orderBy: { name: "asc" } } },
      orderBy: { effectiveFrom: "asc" },
    }),
  ]);
  const paid = await paidByLine(prisma, lines.map((l) => l.id));
  const rows = lines.map((l) => {
    const reversedSheet = l.sheet.status === "REVERSED";
    const s = lineSettlement(l.net, paid.get(l.id));
    return {
      lineId: l.id, sheetId: l.sheet.id, sheetNo: l.sheet.sheetNo, month: iso(l.sheet.month), monthLabel: monthLabel(iso(l.sheet.month)), status: l.sheet.status,
      gross: moneyStr(l.gross.toString()), allowances: moneyStr(l.allowances.toString()), deductions: moneyStr(l.deductions.toString()), net: moneyStr(l.net.toString()),
      paid: s.paid, reversed: s.reversed, unpaid: reversedSheet ? "0.00" : s.unpaid,
    };
  });
  // The structure in force at the start of the range, and every one that starts within it.
  const before = structures.filter((s) => iso(s.effectiveFrom) < range.start);
  const shown = [...before.slice(-1), ...structures.filter((s) => iso(s.effectiveFrom) >= range.start)];
  const sum = (k: "gross" | "allowances" | "deductions" | "net" | "paid" | "unpaid") => moneyStr(rows.filter((r) => r.status === "POSTED").reduce((a, r) => a.plus(dec(r[k])), new D(0)));
  return {
    from: range.from, to: range.to, employee, rows,
    totals: { gross: sum("gross"), allowances: sum("allowances"), deductions: sum("deductions"), net: sum("net"), paid: sum("paid"), unpaid: sum("unpaid") },
    structures: shown.map((s) => ({ id: s.id, effectiveFrom: iso(s.effectiveFrom), gross: moneyStr(s.gross.toString()), note: s.note, components: s.components.map((c) => ({ name: c.name, type: c.type, amount: moneyStr(c.amount.toString()) })) })),
  };
}

// ───────────────────────────── SR4 Allowances and deductions ─────────────────────────────

/** Components of posted sheets by name and employee; an adjustment names the sheet it corrects (S8). */
export async function componentsReport(q: SalaryReportQuery) {
  const range = monthRange(q);
  const comps = await prisma.salarySheetLineComponent.findMany({
    where: {
      ...(q.type ? { type: q.type } : {}),
      line: { ...(q.employeeId ? { employeeId: q.employeeId } : {}), sheet: { status: "POSTED", month: { gte: isoToDbDate(range.start), lte: isoToDbDate(range.end) } } },
    },
    select: {
      id: true, name: true, type: true, amount: true, note: true, recurring: true, adjustsSheet: { select: { id: true, sheetNo: true } },
      line: { select: { employee: { select: employeeSelect }, sheet: { select: { id: true, sheetNo: true, month: true } } } },
    },
    orderBy: [{ line: { sheet: { month: "asc" } } }, { line: { employee: { code: "asc" } } }, { name: "asc" }],
  });
  const rows = comps.map((c) => ({
    id: c.id, month: iso(c.line.sheet.month), monthLabel: monthLabel(iso(c.line.sheet.month)), sheetId: c.line.sheet.id, sheetNo: c.line.sheet.sheetNo,
    employee: c.line.employee, name: c.name, type: c.type, recurring: c.recurring, amount: moneyStr(c.amount.toString()), note: c.note, adjusts: c.adjustsSheet,
  }));
  const byName = new Map<string, { name: string; type: string; count: number; total: Dec }>();
  for (const r of rows) {
    const k = `${r.type}|${r.name}`;
    const g = byName.get(k) ?? { name: r.name, type: r.type, count: 0, total: new D(0) };
    g.count += 1; g.total = g.total.plus(dec(r.amount));
    byName.set(k, g);
  }
  const total = (t: string) => moneyStr(rows.filter((r) => r.type === t).reduce((a, r) => a.plus(dec(r.amount)), new D(0)));
  return {
    from: range.from, to: range.to, rows,
    summary: [...byName.values()].sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name)).map((g) => ({ name: g.name, type: g.type, count: g.count, total: moneyStr(g.total) })),
    allowances: total("ALLOWANCE"), deductions: total("DEDUCTION"),
  };
}

// ───────────────────────────── SR5 6100 payroll vs non-payroll ─────────────────────────────

const NON_PAYROLL_LABEL: Record<string, string> = { EXPENSE: "Expenses", VOUCHER: "Vouchers", OPENING_BALANCE: "Opening balances", INCOME: "Income" };

/**
 * S12 / C5: 6100 movement per month split into payroll (salary sheets and their reversals, dms_is_salary_entry),
 * non-payroll by source (e.g. the Phase 4 "Employee Salaries" expense category) and the year-end close. The three add
 * up to the 6100 ledger movement, worked out separately as a check, so double recording is visible.
 */
export async function payroll6100Report(q: SalaryReportQuery, documentLimit = 2000) {
  const range = monthRange(q);
  const groups = await prisma.$queryRaw<{ month: string; source: string; orig: string | null; payroll: boolean; net: string }[]>`
    SELECT to_char(l."date", 'YYYY-MM') AS month, e."source"::text AS source, o."source"::text AS orig, dms_is_salary_entry(e."id") AS payroll,
           SUM(l."debit" - l."credit")::text AS net
      FROM "journal_entry_lines" l
      JOIN "chart_of_accounts" c ON c."id" = l."accountId" AND c."systemKey" = 'SALARIES_EXPENSE'
      JOIN "journal_entries" e ON e."id" = l."journalEntryId"
      LEFT JOIN "journal_entries" o ON o."id" = e."reversalOfId"
     WHERE l."date" BETWEEN ${range.start}::date AND ${range.end}::date
     GROUP BY 1, 2, 3, 4`;
  const ledger = await prisma.$queryRaw<{ month: string; net: string }[]>`
    SELECT to_char(l."date", 'YYYY-MM') AS month, SUM(l."debit" - l."credit")::text AS net
      FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId" AND c."systemKey" = 'SALARIES_EXPENSE'
     WHERE l."date" BETWEEN ${range.start}::date AND ${range.end}::date
     GROUP BY 1`;
  const ledgerBy = new Map(ledger.map((r) => [r.month, dec(r.net)]));
  const labelOf = (g: { source: string; orig: string | null }) => {
    const src = g.source === "REVERSAL" ? g.orig ?? "REVERSAL" : g.source;
    const label = NON_PAYROLL_LABEL[src] ?? src;
    return g.source === "REVERSAL" ? `${label} (reversals)` : label;
  };
  const months = range.months.map((m) => {
    const gs = groups.filter((g) => g.month === m);
    const payroll = gs.filter((g) => g.payroll).reduce((a, g) => a.plus(dec(g.net)), new D(0));
    const yearEnd = gs.filter((g) => !g.payroll && g.source === "YEAR_END_CLOSE").reduce((a, g) => a.plus(dec(g.net)), new D(0));
    const np = new Map<string, Dec>();
    for (const g of gs.filter((x) => !x.payroll && x.source !== "YEAR_END_CLOSE")) np.set(labelOf(g), (np.get(labelOf(g)) ?? new D(0)).plus(dec(g.net)));
    const nonPayroll = [...np.values()].reduce((a, v) => a.plus(v), new D(0));
    const total = payroll.plus(nonPayroll).plus(yearEnd);
    const led = ledgerBy.get(m) ?? new D(0);
    return {
      month: m, monthLabel: monthLabel(`${m}-01`), payroll: moneyStr(payroll),
      nonPayroll: [...np.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([label, v]) => ({ label, amount: moneyStr(v) })),
      nonPayrollTotal: moneyStr(nonPayroll), yearEnd: moneyStr(yearEnd), total: moneyStr(total), ledger: moneyStr(led), matches: total.equals(led),
    };
  });
  const documents = await prisma.$queryRaw<{ id: string; entryNo: string; date: Date; source: string; orig: string | null; narration: string; net: string }[]>`
    SELECT e."id", e."entryNo", e."date", e."source"::text AS source, o."source"::text AS orig, e."narration", SUM(l."debit" - l."credit")::text AS net
      FROM "journal_entry_lines" l
      JOIN "chart_of_accounts" c ON c."id" = l."accountId" AND c."systemKey" = 'SALARIES_EXPENSE'
      JOIN "journal_entries" e ON e."id" = l."journalEntryId"
      LEFT JOIN "journal_entries" o ON o."id" = e."reversalOfId"
     WHERE l."date" BETWEEN ${range.start}::date AND ${range.end}::date AND e."source" <> 'YEAR_END_CLOSE' AND NOT dms_is_salary_entry(e."id")
     GROUP BY e."id", e."entryNo", e."date", e."source", o."source", e."narration"
     ORDER BY e."date", e."entryNo"
     LIMIT ${documentLimit + 1}`;
  const sum = (k: "payroll" | "nonPayrollTotal" | "yearEnd" | "total" | "ledger") => moneyStr(months.reduce((a, m) => a.plus(dec(m[k])), new D(0)));
  return {
    from: range.from, to: range.to, months,
    totals: { payroll: sum("payroll"), nonPayroll: sum("nonPayrollTotal"), yearEnd: sum("yearEnd"), total: sum("total"), ledger: sum("ledger") },
    matches: months.every((m) => m.matches),
    documentsTruncated: documents.length > documentLimit,
    documents: documents.slice(0, documentLimit).map((x) => ({ id: x.id, entryNo: x.entryNo, date: iso(x.date), source: x.source, label: labelOf(x), narration: x.narration, amount: moneyStr(x.net) })),
  };
}

// ───────────────────────────── Dispatch and CSV ─────────────────────────────

export async function runSalaryReport(report: SalaryReportKey, raw: unknown) {
  const q = parseInput(salaryReportQuerySchema, raw ?? {});
  switch (report) {
    case "payable": return payableReport(q);
    case "payments": return paymentsReport(q);
    case "employee-history": return employeeHistoryReport(q);
    case "components": return componentsReport(q);
    case "payroll-6100": return payroll6100Report(q);
  }
}

const f = (d: string) => formatDate(d);

/** Rows a file of this report has, for the size limit (OD-29). */
export const salaryReportSize = (r: Awaited<ReturnType<typeof runSalaryReport>>) =>
  "documents" in r ? Math.max(r.months.length, r.documentsTruncated ? EXPORT_LIMITS.csv + 1 : r.documents.length) : r.rows.length;

/**
 * The report as a file: CSV rows and, made from the same rows, the table for Excel and PDF. Refused above the limits of OD-29;
 * audited EXPORT with the filters and row count (parent §9.2). No exported data is stored.
 */
export async function exportSalaryReport(actor: AuthContext, report: SalaryReportKey, raw: unknown, format: "csv" | "xlsx" | "pdf", meta: Meta): Promise<{ fileName: string; rows: Cells; table: ReportTable }> {
  const q = parseInput(salaryReportQuerySchema, raw ?? {});
  let rows: Cells;
  let name: string;
  let count: number;
  let shape: Pick<ReportTable, "columns" | "rows" | "totals" | "strong" | "more" | "notes">;
  let about: [string, string][];
  const range = (r: { from: string; to: string }): [string, string] => ["Months", `${monthLabel(`${r.from}-01`)} to ${monthLabel(`${r.to}-01`)}`];
  switch (report) {
    case "payable": {
      const r = await payableReport(q);
      rows = [[SALARY_REPORTS.payable, `As at ${f(r.asOf)}`], [], ["Employee code", "Employee", "Month", "Sheet", "Net", "Paid", "Reversed", "Unpaid"],
        ...r.rows.map((x) => [x.employee.code, x.employee.name, x.monthLabel, x.sheetNo, x.net, x.paid, x.reversed, x.unpaid]),
        ["", "Total", "", "", "", "", "", r.total], ...(r.ledger !== null ? [["", "2410 Salaries Payable (Payroll) balance", "", "", "", "", "", r.ledger]] : [])];
      name = `salary-payable-${r.asOf}`; count = r.rows.length;
      about = [["As at", f(r.asOf)], ...(r.from && r.to ? [range({ from: r.from, to: r.to })] : [])];
      shape = { columns: columnsOf(rows[2], "ttttmmmm"), rows: rows.slice(3, 3 + count).map(rowOf), totals: rowOf(rows[3 + count]), notes: r.ledger !== null ? [`2410 Salaries Payable (Payroll) balance: ${displayValue(r.ledger, "money")}`] : [] };
      break;
    }
    case "payments": {
      const r = await paymentsReport(q);
      rows = [[SALARY_REPORTS.payments, `${f(r.from)} to ${f(r.to)}`], [], ["Date", "Type", "Number", "Payment", "Employee code", "Employee", "Month", "Sheet", "Account", "Amount", "Reference", "By", "Reversal", "Reason"],
        ...r.rows.map((x) => [f(x.date), x.kind === "PAYMENT" ? "Payment" : "Reversal", x.number, x.paymentNo, x.employee.code, x.employee.name, x.monthLabel, x.sheetNo, x.account, x.amount, x.reference, x.by, x.reversalNo, x.reason]),
        [], ["", "Paid", "", "", "", "", "", "", "", r.paid], ["", "Reversed", "", "", "", "", "", "", "", r.reversed], ["", "Net", "", "", "", "", "", "", "", r.net]];
      name = `salary-payments-${r.from}-to-${r.to}`; count = r.rows.length;
      about = [["Period", `${f(r.from)} to ${f(r.to)}`]];
      shape = { columns: columnsOf(rows[2], "tttttttttmtttt"), ...withTotals(rows.slice(3)), totals: null, notes: [] };
      break;
    }
    case "employee-history": {
      const r = await employeeHistoryReport(q);
      rows = [[SALARY_REPORTS["employee-history"], `${r.employee.name} (${r.employee.code})`, `${monthLabel(`${r.from}-01`)} to ${monthLabel(`${r.to}-01`)}`], [],
        ["Month", "Sheet", "Status", "Gross", "Allowances", "Deductions", "Net", "Paid", "Reversed", "Unpaid"],
        ...r.rows.map((x) => [x.monthLabel, x.sheetNo, x.status, x.gross, x.allowances, x.deductions, x.net, x.paid, x.reversed, x.unpaid]),
        ["Total (posted)", "", "", r.totals.gross, r.totals.allowances, r.totals.deductions, r.totals.net, r.totals.paid, "", r.totals.unpaid], [],
        ["Structure from", "Gross", "Components"], ...r.structures.map((s) => [f(s.effectiveFrom), s.gross, s.components.map((c) => `${c.name} (${c.type === "ALLOWANCE" ? "+" : "−"}${c.amount})`).join("; ")])];
      name = `salary-history-${r.employee.code}-${r.from}-to-${r.to}`; count = r.rows.length;
      about = [["Employee", `${r.employee.name} (${r.employee.code})`], range(r)];
      shape = {
        columns: columnsOf(rows[2], "tttmmmmmmm"), rows: rows.slice(3, 3 + count).map(rowOf), totals: rowOf(rows[3 + count]), notes: ["A reversed sheet is listed but not counted in the total."],
        more: [{ title: "Salary structures", columns: columnsOf(rows[5 + count], "tmt"), rows: rows.slice(6 + count).map(rowOf) }],
      };
      break;
    }
    case "components": {
      const r = await componentsReport(q);
      rows = [[SALARY_REPORTS.components, `${monthLabel(`${r.from}-01`)} to ${monthLabel(`${r.to}-01`)}`], [],
        ["Month", "Sheet", "Employee code", "Employee", "Component", "Type", "Recurring", "Amount", "Corrects sheet", "Note"],
        ...r.rows.map((x) => [x.monthLabel, x.sheetNo, x.employee.code, x.employee.name, x.name, x.type === "ALLOWANCE" ? "Allowance" : "Deduction", x.recurring ? "Recurring" : "One-time", x.amount, x.adjusts?.sheetNo ?? "", x.note]),
        [], ["", "", "", "", "Total allowances", "", "", r.allowances], ["", "", "", "", "Total deductions", "", "", r.deductions]];
      name = `salary-components-${r.from}-to-${r.to}`; count = r.rows.length;
      about = [range(r)];
      shape = { columns: columnsOf(rows[2], "tttttttmtt"), ...withTotals(rows.slice(3)), totals: null, notes: [] };
      break;
    }
    case "payroll-6100": {
      const r = await payroll6100Report(q, EXPORT_LIMITS.csv);
      assertExportSize(salaryReportSize(r), format);
      rows = [[SALARY_REPORTS["payroll-6100"], `${monthLabel(`${r.from}-01`)} to ${monthLabel(`${r.to}-01`)}`], [],
        ["Month", "Payroll (salary sheets)", "Non-payroll", "Non-payroll detail", "Year-end close", "Total", "6100 ledger", "Matches"],
        ...r.months.map((m) => [m.monthLabel, m.payroll, m.nonPayrollTotal, m.nonPayroll.map((x) => `${x.label}: ${x.amount}`).join("; "), m.yearEnd, m.total, m.ledger, m.matches ? "Yes" : "No"]),
        ["Total", r.totals.payroll, r.totals.nonPayroll, "", r.totals.yearEnd, r.totals.total, r.totals.ledger, r.matches ? "Yes" : "No"], [],
        ["Non-payroll documents"], ["Date", "Entry", "Source", "Narration", "Amount"], ...r.documents.map((x) => [f(x.date), x.entryNo, x.label, x.narration, x.amount])];
      name = `salary-6100-${r.from}-to-${r.to}`; count = r.months.length;
      about = [range(r)];
      shape = {
        columns: columnsOf(rows[2], "tmmtmmmt"), rows: rows.slice(3, 3 + count).map(rowOf), totals: rowOf(rows[3 + count]), notes: [],
        more: [{ title: "Non-payroll documents", columns: columnsOf(rows[6 + count], "ttttm"), rows: rows.slice(7 + count).map(rowOf) }],
      };
      break;
    }
  }
  assertExportSize(count, format);
  const filters = Object.fromEntries(Object.entries(q).filter(([k, v]) => k !== "format" && v !== undefined && v !== ""));
  await audit(prisma, { userId: actor.user.id, action: "EXPORT", entity: SALARY_REPORT_ENTITY, entityId: report, after: { format: format.toUpperCase(), report, filters, rowCount: count }, ...meta });
  const chosen: [string, string][] = [];
  if (q.employeeId && report !== "employee-history" && report !== "payroll-6100") chosen.push(["Employee", (await prisma.employee.findUnique({ where: { id: q.employeeId }, select: { name: true } }))?.name ?? "Unknown"]);
  if (q.moneyAccountId && report === "payments") chosen.push(["Account", (await prisma.moneyAccount.findUnique({ where: { id: q.moneyAccountId }, select: { name: true } }))?.name ?? "Unknown"]);
  if (q.type && report === "components") chosen.push(["Type", q.type === "ALLOWANCE" ? "Allowances" : "Deductions"]);
  return { fileName: `${name}.csv`, rows, table: { title: SALARY_REPORTS[report], filters: [...about, ...chosen], fileName: name, ...shape } };
}

/** Rows followed by a blank line and their totals: the totals bold. */
function withTotals(cells: Cells) {
  const end = cells.findIndex((r) => !r.length);
  const rows = [...cells.slice(0, end), ...cells.slice(end + 1)].map(rowOf);
  return { rows, strong: rows.map((_, i) => i).slice(end) };
}

// ───────────────────────────── Payslip (S14, OD-12) ─────────────────────────────

/**
 * The payslip of one sheet line (S14: salary:VIEW, browser print). OD-12: only lines of POSTED sheets with net > 0;
 * a reversed sheet is void and has none. Paid and unpaid are as at today. No legacy employee field is read (S13).
 */
export async function getPayslip(lineId: string) {
  const l = await prisma.salarySheetLine.findUnique({
    where: { id: lineId },
    select: {
      id: true, gross: true, allowances: true, deductions: true, net: true,
      employee: { select: { id: true, code: true, name: true, designation: true, department: true } },
      sheet: { select: { id: true, sheetNo: true, month: true, periodEnd: true, status: true, approvedAt: true } },
      components: { select: { id: true, name: true, type: true, amount: true, recurring: true, note: true, adjustsSheet: { select: { sheetNo: true } } }, orderBy: [{ type: "asc" }, { name: "asc" }] },
      payments: {
        select: { id: true, paymentNo: true, date: true, amount: true, reference: true, moneyAccount: { select: { name: true } }, reversal: { select: { reversalNo: true, date: true } } },
        orderBy: [{ date: "asc" }, { paymentNo: "asc" }],
      },
    },
  });
  if (!l || l.sheet.status !== "POSTED" || !dec(l.net.toString()).gt(0)) {
    throw new AppError("NOT_FOUND", "A payslip is issued only for a line of a posted salary sheet with pay");
  }
  const s = lineSettlement(l.net, (await paidByLine(prisma, [l.id])).get(l.id));
  return {
    lineId: l.id, employee: l.employee,
    sheet: { id: l.sheet.id, sheetNo: l.sheet.sheetNo, month: iso(l.sheet.month), monthLabel: monthLabel(iso(l.sheet.month)), periodEnd: iso(l.sheet.periodEnd) },
    gross: moneyStr(l.gross.toString()), allowances: moneyStr(l.allowances.toString()), deductions: moneyStr(l.deductions.toString()), net: moneyStr(l.net.toString()),
    components: l.components.map((c) => ({ id: c.id, name: c.name, type: c.type, amount: moneyStr(c.amount.toString()), recurring: c.recurring, note: c.note, adjusts: c.adjustsSheet?.sheetNo ?? null })),
    payments: l.payments.map((p) => ({ id: p.id, paymentNo: p.paymentNo, date: iso(p.date), amount: moneyStr(p.amount.toString()), reference: p.reference, account: p.moneyAccount.name, reversal: p.reversal ? { reversalNo: p.reversal.reversalNo, date: iso(p.reversal.date) } : null })),
    paid: s.paid, reversed: s.reversed, unpaid: s.unpaid, asOf: todayISO(),
  };
}

/** The payslip as a PDF (S14: the same permission and content as the page); audited like every file, without amounts. */
export async function exportPayslip(actor: AuthContext, lineId: string, meta: Meta) {
  const slip = await getPayslip(lineId);
  await audit(prisma, { userId: actor.user.id, action: "EXPORT", entity: SALARY_REPORT_ENTITY, entityId: "payslip", after: { format: "PDF", report: "payslip", filters: { lineId, sheetNo: slip.sheet.sheetNo }, rowCount: 1 }, ...meta });
  return slip;
}
export type Payslip = Awaited<ReturnType<typeof getPayslip>>;
