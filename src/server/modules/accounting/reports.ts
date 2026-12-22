import "server-only";
import { prisma } from "../../db";
import { AppError, forbidden } from "../../errors";
import { audit } from "../../audit";
import { can, type AuthContext } from "../../auth/session";
import { balanceSheet, cashbook, cashFlow, cashPosition, generalLedger, profitLoss, supplierStatement, trialBalance, assertRange } from "./statements";
import { VOUCHER_LABEL } from "./vouchers";
import { maskLedger } from "../salary/masking";
import { assertExportSize } from "../../reports/export-audit";
import { columnsOf, rowOf, statementRows, type Cell } from "../../reports/from-cells";
import type { ReportTable } from "../../reports/types";
import { dbDateToISO, formatDate, monthStartISO, todayISO } from "@/lib/dates";
import { moneyStr } from "@/lib/money";

type Meta = { ip?: string | null; requestId?: string | null };

/** Statements served by GET /api/v1/accounting/reports/:report (plan §M8, D17). */
export const REPORTS = {
  "trial-balance": "Trial Balance",
  "general-ledger": "General Ledger",
  "profit-loss": "Profit & Loss",
  "balance-sheet": "Balance Sheet",
  "cash-flow": "Cash Flow",
  cashbook: "Cashbook",
  "cash-position": "Cash & Bank Position",
  "supplier-statement": "Supplier Statement",
  "voucher-register": "Voucher Register",
  "expense-register": "Expense Register",
  "income-register": "Income Register",
} as const;
export type ReportKey = keyof typeof REPORTS;
export const isReport = (k: string): k is ReportKey => k in REPORTS;

export type ReportParams = { asOf?: string; from?: string; to?: string; accountId?: string; moneyAccountId?: string; supplierId?: string };

/** reports:VIEW for everything; the General Ledger and Cashbook also need accounting:VIEW (plan §8). */
export function assertReportAccess(auth: AuthContext, report: ReportKey, csv: boolean) {
  if (!can(auth, "reports", "VIEW")) throw forbidden("You do not have permission to view financial statements");
  if ((report === "general-ledger" || report === "cashbook") && !can(auth, "accounting", "VIEW")) throw forbidden("The ledger needs the accounting view permission");
  if (csv && !can(auth, "reports", "EXPORT")) throw forbidden("You do not have permission to export statements");
}

export function defaults(p: ReportParams) {
  const to = p.to || todayISO();
  return { asOf: p.asOf || todayISO(), to, from: p.from || monthStartISO(to) };
}

function need(v: string | undefined, field: string, what: string) {
  if (!v) throw new AppError("VALIDATION_ERROR", `Choose ${what}`, { fieldErrors: { [field]: [`Choose ${what}`] } });
  return v;
}

async function register(kind: "voucher" | "expense" | "income", from: string, to: string) {
  assertRange(from, to);
  const date = { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) };
  if (kind === "voucher") {
    const rows = await prisma.voucher.findMany({ where: { date, status: { in: ["POSTED", "REVERSED"] } }, orderBy: [{ date: "asc" }, { voucherNo: "asc" }] });
    return rows.map((r) => ({ id: r.id, date: dbDateToISO(r.date), no: r.voucherNo ?? "", type: VOUCHER_LABEL[r.type], detail: r.narration, reference: r.reference ?? "", amount: moneyStr(r.amount.toString()), status: r.status }));
  }
  const include = { category: { select: { name: true } }, moneyAccount: { select: { name: true } } } as const;
  const rows = kind === "expense"
    ? (await prisma.expense.findMany({ where: { date }, include, orderBy: [{ date: "asc" }, { expenseNo: "asc" }] })).map((r) => ({ ...r, no: r.expenseNo }))
    : (await prisma.income.findMany({ where: { date }, include, orderBy: [{ date: "asc" }, { incomeNo: "asc" }] })).map((r) => ({ ...r, no: r.incomeNo }));
  return rows.map((r) => ({ id: r.id, date: dbDateToISO(r.date), no: r.no, type: r.category.name, detail: [r.moneyAccount.name, r.description].filter(Boolean).join(" · "), reference: r.reference ?? "", amount: moneyStr(r.amount.toString()), status: r.status }));
}

/**
 * The statement for this viewer. The General Ledger and Cashbook are masked for a viewer without salary:VIEW (Phase 5
 * Step 6e, S11 / P6: salary lines aggregated per date into `Salary — restricted`); every other statement shows
 * account totals only and is the same for everyone.
 */
export async function runReport(report: ReportKey, p: ReportParams, auth: AuthContext) {
  const d = defaults(p);
  switch (report) {
    case "trial-balance": return trialBalance(d.asOf);
    case "general-ledger": return maskLedger(auth, await generalLedger(need(p.accountId, "accountId", "an account"), d.from, d.to));
    case "profit-loss": return profitLoss(d.from, d.to);
    case "balance-sheet": return balanceSheet(d.asOf);
    case "cash-flow": return cashFlow(d.from, d.to);
    case "cashbook": return maskLedger(auth, await cashbook(need(p.moneyAccountId, "moneyAccountId", "a cash, bank or mobile account"), d.from, d.to));
    case "cash-position": return cashPosition(d.asOf);
    case "supplier-statement": return supplierStatement(need(p.supplierId, "supplierId", "a supplier"), d.from, d.to);
    case "voucher-register": return { from: d.from, to: d.to, rows: await register("voucher", d.from, d.to) };
    case "expense-register": return { from: d.from, to: d.to, rows: await register("expense", d.from, d.to) };
    case "income-register": return { from: d.from, to: d.to, rows: await register("income", d.from, d.to) };
  }
}

/** Rows in a file, for the size limit (OD-29): entries or accounts, not headings and totals. */
export const statementSize = (r: unknown) => (r as { rows?: unknown[] }).rows?.length ?? 0;

/**
 * The statement as a file: CSV rows (escaped against formula injection by csvResponse) and, made from the same rows, the table
 * for Excel and PDF. Refused above the limits of OD-29; audited with filters and row count, never the data.
 */
export async function exportStatement(auth: AuthContext, report: ReportKey, p: ReportParams, format: "csv" | "xlsx" | "pdf", meta: Meta): Promise<{ name: string; rows: Cell[][]; table: ReportTable }> {
  const r = await runReport(report, p, auth);
  const d = defaults(p);
  const f = (iso: Date | string) => formatDate(iso);
  let rows: Cell[][];
  let name: string;
  const lines = statementSize(r);
  assertExportSize(lines, format);
  switch (report) {
    case "trial-balance": {
      const t = r as Awaited<ReturnType<typeof trialBalance>>;
      rows = [["Trial Balance as at", f(t.asOf)], [], ["Code", "Account", "Type", "Debit", "Credit"], ...t.lines.map((l) => [l.code, l.name, l.type, l.debit, l.credit]), ["", "Total", "", t.totalDebit, t.totalCredit]];
      name = `trial-balance-${t.asOf}`; break;
    }
    case "general-ledger": case "cashbook": {
      const g = r as Awaited<ReturnType<typeof generalLedger>>;
      rows = [[`${g.account.code} ${g.account.name}`, `${f(g.from)} to ${f(g.to)}`], [], ["Date", "Entry", "Narration", "Party", "Debit", "Credit", "Balance"],
        ["", "", "Opening balance", "", "", "", g.opening], ...g.rows.map((l) => [f(l.date), l.entryNo, l.memo ? `${l.narration} (${l.memo})` : l.narration, l.party, l.debit, l.credit, l.balance]),
        ["", "", "Closing balance", "", g.totalDebit, g.totalCredit, g.closing]];
      name = `${report}-${g.account.code}-${g.from}-to-${g.to}`; break;
    }
    case "profit-loss": {
      const pl = r as Awaited<ReturnType<typeof profitLoss>>;
      rows = [["Profit & Loss", `${f(pl.from)} to ${f(pl.to)}`], []];
      for (const s of pl.sections) {
        rows.push([s.title], ...s.lines.map((l) => [l.code, l.name, l.amount]), ["", `Total ${s.title.toLowerCase()}`, s.total], []);
        if (s.key === "costOfSales") rows.push(["", "Gross profit", pl.grossProfit], []);
      }
      rows.push(["", "Net profit", pl.netProfit]);
      name = `profit-loss-${pl.from}-to-${pl.to}`; break;
    }
    case "balance-sheet": {
      const b = r as Awaited<ReturnType<typeof balanceSheet>>;
      rows = [["Balance Sheet as at", f(b.asOf)], []];
      const block = (title: string, groups: typeof b.assets.groups, total: string, extra?: Cell[]) => {
        rows.push([title]);
        for (const g of groups) rows.push([g.code, g.name, ""], ...g.lines.map((l) => [l.code, `  ${l.name}`, l.amount]), ["", `Total ${g.name}`, g.total]);
        if (extra) rows.push(extra);
        rows.push(["", `Total ${title.toLowerCase()}`, total], []);
      };
      block("Assets", b.assets.groups, b.assets.total);
      block("Liabilities", b.liabilities.groups, b.liabilities.total);
      block("Equity", b.equity.groups, b.equity.total, ["", "Profit not yet closed", b.equity.profitNotClosed]);
      rows.push(["", "Total liabilities and equity", b.totalLiabilitiesAndEquity]);
      name = `balance-sheet-${b.asOf}`; break;
    }
    case "cash-flow": {
      const c = r as Awaited<ReturnType<typeof cashFlow>>;
      rows = [["Cash Flow", `${f(c.from)} to ${f(c.to)}`], [], ["", "Opening cash, bank and mobile balance", c.opening], []];
      for (const [k, title] of [["operating", "Operating activities"], ["investing", "Investing activities"], ["financing", "Financing activities"], ["unclassified", "Unclassified"]] as const) {
        rows.push([title], ...c[k].items.map((i) => ["", i.label, i.amount]), ["", `Net cash from ${title.toLowerCase()}`, c[k].total], []);
      }
      rows.push(["", "Net change", c.netChange], ["", "Closing cash, bank and mobile balance", c.closing]);
      name = `cash-flow-${c.from}-to-${c.to}`; break;
    }
    case "cash-position": {
      const c = r as Awaited<ReturnType<typeof cashPosition>>;
      rows = [["Cash & bank position as at", f(c.asOf)], [], ["Code", "Account", "Kind", "Balance"], ...c.rows.map((a) => [a.code, a.name, a.kind, a.balance]), ["", "Total", "", c.total]];
      name = `cash-position-${c.asOf}`; break;
    }
    case "supplier-statement": {
      const s = r as Awaited<ReturnType<typeof supplierStatement>>;
      rows = [[`${s.supplier.companyName} (${s.supplier.code})`, `${f(s.from)} to ${f(s.to)}`], [], ["Date", "Entry", "Narration", "Debit", "Credit", "Balance (we owe)"],
        ["", "", "Opening balance", "", "", s.opening], ...s.rows.map((l) => [f(l.date), l.entryNo, l.narration, l.debit, l.credit, l.balance]), ["", "", "Closing balance", "", "", s.closing]];
      name = `supplier-statement-${s.supplier.code}-${s.from}-to-${s.to}`; break;
    }
    default: {
      const g = r as { from: string; to: string; rows: Awaited<ReturnType<typeof register>> };
      rows = [[REPORTS[report], `${f(g.from)} to ${f(g.to)}`], [], ["Date", "Number", report === "voucher-register" ? "Type" : "Category", "Details", "Reference", "Amount", "Status"],
        ...g.rows.map((x) => [f(x.date), x.no, x.type, x.detail, x.reference, x.amount, x.status])];
      name = `${report}-${g.from}-to-${g.to}`;
    }
  }
  await audit(prisma, { userId: auth.user.id, action: "EXPORT", entity: "Report", entityId: report, after: { report, ...p, from: d.from, to: d.to, asOf: d.asOf, format: format.toUpperCase(), rowCount: lines }, ...meta });
  return { name: `${name}.csv`, rows, table: statementTable(report, rows, name, d) };
}

const AS_AT = new Set<ReportKey>(["trial-balance", "balance-sheet", "cash-position"]);
/** Column types of the statements that have a heading row (row 3 of the CSV); the others are Account code, name and amount. */
const HEADED: Partial<Record<ReportKey, string>> = {
  "trial-balance": "tttmm", "general-ledger": "ttttmmm", cashbook: "ttttmmm", "cash-position": "tttm", "supplier-statement": "tttmmm",
  "voucher-register": "tttttmt", "expense-register": "tttttmt", "income-register": "tttttmt",
};

/** Excel and PDF table made from the CSV rows, so the files cannot differ. */
function statementTable(report: ReportKey, cells: Cell[][], fileName: string, d: ReturnType<typeof defaults>): ReportTable {
  const types = HEADED[report];
  const when: [string, string] = AS_AT.has(report) ? ["As at", formatDate(d.asOf)] : ["Period", `${formatDate(d.from)} to ${formatDate(d.to)}`];
  const party: [string, string][] = report === "general-ledger" || report === "cashbook" ? [["Account", String(cells[0][0])]] : report === "supplier-statement" ? [["Supplier", String(cells[0][0])]] : [];
  const base = { title: REPORTS[report], filters: [...party, when], notes: [], fileName };
  if (!types) return { ...base, columns: columnsOf(["Code", "Account", "Amount"], "ttm"), ...statementRows(cells.slice(2)), totals: null };
  const body = cells.slice(3);
  const totals = report.endsWith("-register") ? null : body.pop()!;
  return { ...base, columns: columnsOf(cells[2], types), ...statementRows(body), totals: totals && rowOf(totals) };
}
