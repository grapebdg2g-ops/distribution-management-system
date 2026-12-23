import "server-only";
import { prisma, Prisma } from "../../db";
import { AppError } from "../../errors";
import { dec, moneyStr } from "@/lib/money";
import { dbDateToISO, formatDate, formatDateTime, isoToDbDate } from "@/lib/dates";
import { monthLabel } from "@/lib/salary-calc";
import { EXPORT_LIMITS } from "../../reports/export-audit";
import type { ReportRow, ReportTable } from "../../reports/types";
import { repStatement } from "../sr/ledger";
import { targetAchievementReport } from "../sr/targets";
import type { AdjustmentKind } from "../sr/adjustments";
import { messagesForReport } from "../messaging/log";
import { reportDay, reportMonths, reportRange, STATUS_NAMES, type ReportQuery } from "./filters";
import { byName, col, period, sumOf, totalRow } from "./table";

/** SR/DSR, commission, targets and the delivery log (docs/PHASE5_STEP8_PLAN.md §4, Step 8c). */

const MAX = EXPORT_LIMITS.csv;
const tooMany = () => new AppError("VALIDATION_ERROR", `More than ${MAX.toLocaleString("en-US")} rows. Choose a shorter period or more filters.`);
const day = (d: Date) => formatDate(dbDateToISO(d));
const monthsText = (r: { from: string; to: string }) => (r.from === r.to ? monthLabel(`${r.from}-01`) : `${monthLabel(`${r.from}-01`)} to ${monthLabel(`${r.to}-01`)}`);
const repSelect = { code: true, employee: { select: { name: true } } } as const;
/** Documents dated in the period of one rep or all, one row over the limit so that nothing is cut silently. */
const listed = (range: { from: string; to: string }, repId?: string) => ({
  where: { date: { gte: isoToDbDate(range.from), lte: isoToDbDate(range.to) }, ...(repId ? { repId } : {}) },
  take: MAX + 1,
});

/** SR/DSR Receivable (1250) and Commission Payable (2300) of each rep on a day, from the ledger. */
export async function repBalancesReport(title: string, q: ReportQuery): Promise<ReportTable> {
  const asOf = reportDay(q);
  const raw = await prisma.$queryRaw<{ code: string; name: string; type: string; status: string; held: string; commission: string }[]>`
    SELECT r."code", e."name", r."type"::text AS type, r."status"::text AS status,
      COALESCE(SUM(l."debit" - l."credit") FILTER (WHERE c."systemKey" = 'SR_RECEIVABLE'), 0)::text AS held,
      COALESCE(SUM(l."credit" - l."debit") FILTER (WHERE c."systemKey" = 'COMMISSION_PAYABLE'), 0)::text AS commission
    FROM "journal_entry_lines" l
    JOIN "chart_of_accounts" c ON c."id" = l."accountId" AND c."systemKey" IN ('SR_RECEIVABLE', 'COMMISSION_PAYABLE')
    JOIN "sales_representatives" r ON r."id" = l."salesRepId" JOIN "employees" e ON e."id" = r."employeeId"
    WHERE l."date" <= ${asOf}::date ${q.repId ? Prisma.sql`AND r."id" = ${q.repId}` : Prisma.empty}
    GROUP BY 1, 2, 3, 4`;
  const rows: ReportRow[] = raw.filter((r) => !dec(r.held).isZero() || !dec(r.commission).isZero())
    .map((r) => ({ code: r.code, name: r.name, type: r.type, status: r.status === "ACTIVE" ? "Active" : "Inactive", held: moneyStr(r.held), commission: moneyStr(r.commission) })).sort(byName);
  const columns = [col("code", "Code"), col("name", "SR / DSR"), col("type", "Type"), col("status", "Status"), col("held", "Cash held (৳)", "money"), col("commission", "Commission we owe (৳)", "money")];
  return {
    title, columns, rows, totals: totalRow(rows, columns), filters: [["As at", formatDate(asOf)]],
    notes: ["From the SR / DSR Receivable and Commission Payable ledgers. Those with nothing on either side are left out.", "Cash held includes any shortage until it is deposited, written off or offset."],
    fileName: `sr-balances-${asOf}`,
  };
}

/** Every ledger entry on one rep's receivable, with opening and closing balance: the statement of the SR/DSR page. */
export async function repStatementReport(title: string, q: ReportQuery): Promise<ReportTable> {
  const range = reportRange(q);
  if (!q.repId) throw new AppError("VALIDATION_ERROR", "Choose an SR / DSR", { fieldErrors: { repId: ["Choose an SR / DSR"] } });
  const s = await repStatement(q.repId, "SR_RECEIVABLE", range, null, MAX + 1);
  if (s.lines.length > MAX) throw tooMany();
  return {
    title, filters: [["Period", period(range)]],
    columns: [col("date", "Date"), col("entryNo", "Entry"), col("narration", "Details"), col("debit", "Collected (৳)", "money"), col("credit", "Settled (৳)", "money"), col("balance", "Held (৳)", "money")],
    rows: [{ narration: "Held at start", balance: s.opening }, ...s.lines.map((l) => ({ date: formatDate(l.date), entryNo: l.entryNo, narration: l.narration, debit: l.debit, credit: l.credit, balance: l.balance }))],
    totals: { date: "Held at end", debit: s.debit, credit: s.credit, balance: s.closing }, strong: [0],
    notes: ["From the SR / DSR Receivable ledger: held at start + collected − settled = held at end.", "Settled means deposited, written off or offset by commission. A reversal is an entry of its own on its own date."],
    fileName: `sr-statement-${range.from}-to-${range.to}`,
  };
}

const REVERSED_NOTE = "A document that was reversed is listed but not counted in the total. The field collections report follows the ledger instead: there a reversal counts on its own date.";

export async function depositsReport(title: string, q: ReportQuery): Promise<ReportTable> {
  const range = reportRange(q);
  const { where, take } = listed(range, q.repId);
  const docs = await prisma.srDeposit.findMany({ where: { ...where, ...(q.accountId ? { moneyAccountId: q.accountId } : {}) }, take, include: { rep: { select: repSelect }, moneyAccount: { select: { name: true } } }, orderBy: [{ date: "asc" }, { depositNo: "asc" }] });
  if (docs.length > MAX) throw tooMany();
  const rows: ReportRow[] = docs.map((x) => ({
    date: day(x.date), no: x.depositNo, code: x.rep.code, name: x.rep.employee.name, account: x.moneyAccount.name, reference: x.reference, status: x.status === "POSTED" ? "Posted" : "Reversed", amount: moneyStr(x.amount.toString()),
  }));
  return {
    title, rows, totals: { date: "Total posted", amount: sumOf(rows.filter((r) => r.status === "Posted"), "amount") }, filters: [["Period", period(range)]],
    columns: [col("date", "Date"), col("no", "Deposit"), col("code", "Code"), col("name", "SR / DSR"), col("account", "Account"), col("reference", "Reference"), col("status", "Status"), col("amount", "Amount (৳)", "money")],
    notes: ["Deposits by their own date.", REVERSED_NOTE], fileName: `sr-deposits-${range.from}-to-${range.to}`,
  };
}

/** Posted shortage write-offs or commission offsets; requests waiting or refused are not in the books and not here. */
export async function adjustmentsReport(kind: AdjustmentKind, title: string, q: ReportQuery): Promise<ReportTable> {
  const range = reportRange(q);
  const { where, take } = listed(range, q.repId);
  const include = { rep: { select: repSelect }, reversal: { select: { reversalNo: true, date: true } } } as const;
  const posted = { ...where, status: "POSTED" as const };
  const docs = kind === "writeOff"
    ? (await prisma.srWriteOff.findMany({ where: posted, take, include, orderBy: [{ date: "asc" }, { writeOffNo: "asc" }] })).map((x) => ({ ...x, no: x.writeOffNo }))
    : (await prisma.commissionOffset.findMany({ where: posted, take, include, orderBy: [{ date: "asc" }, { offsetNo: "asc" }] })).map((x) => ({ ...x, no: x.offsetNo }));
  if (docs.length > MAX) throw tooMany();
  const rows: ReportRow[] = docs.map((x) => ({
    date: day(x.date), no: x.no, code: x.rep.code, name: x.rep.employee.name, reason: x.reason,
    status: x.reversal ? `Reversed ${day(x.reversal.date)} (${x.reversal.reversalNo})` : "Posted", amount: moneyStr(x.amount.toString()),
  }));
  return {
    title, rows, totals: { date: "Total posted", amount: sumOf(rows.filter((r) => r.status === "Posted"), "amount") }, filters: [["Period", period(range)]],
    columns: [col("date", "Date"), col("no", kind === "writeOff" ? "Write-off" : "Offset"), col("code", "Code"), col("name", "SR / DSR"), col("reason", "Reason"), col("status", "Status"), col("amount", "Amount (৳)", "money")],
    notes: ["Approved and posted documents by their own date; requests that wait for approval or were refused are not shown.", REVERSED_NOTE],
    fileName: `${kind === "writeOff" ? "sr-write-offs" : "commission-offsets"}-${range.from}-to-${range.to}`,
  };
}

export async function commissionReport(title: string, q: ReportQuery): Promise<ReportTable> {
  const months = reportMonths(q);
  const list = await prisma.commissionStatement.findMany({
    where: { month: { gte: isoToDbDate(`${months.from}-01`), lte: isoToDbDate(`${months.to}-01`) }, ...(q.repId ? { repId: q.repId } : {}), ...(q.status ? { status: q.status } : {}) },
    include: { rep: { select: repSelect }, journalEntry: { select: { entryNo: true } } }, orderBy: [{ month: "desc" }, { rep: { code: "asc" } }], take: MAX + 1,
  });
  if (list.length > MAX) throw tooMany();
  const rows: ReportRow[] = list.map((x) => ({
    month: monthLabel(dbDateToISO(x.month)), no: x.statementNo, code: x.rep.code, name: x.rep.employee.name, status: STATUS_NAMES[x.status], entry: x.journalEntry?.entryNo ?? null,
    base: moneyStr(x.base.toString()), amount: moneyStr(x.amount.toString()),
  }));
  const columns = [col("month", "Month"), col("no", "Statement"), col("code", "Code"), col("name", "SR / DSR"), col("status", "Status"), col("entry", "Journal"), col("base", "Base (৳)", "money"), col("amount", "Commission (৳)", "money")];
  return {
    title, columns, rows, totals: totalRow(rows, columns), filters: [["Months", monthsText(months)]],
    notes: ["The total covers every statement shown. Only posted statements are in the books: choose that status to leave out drafts and those waiting for approval."],
    fileName: `commission-statements-${months.from}-to-${months.to}`,
  };
}

/** The target page's own function (Step 5), so both always show the same figures. */
export async function targetsReport(title: string, q: ReportQuery): Promise<ReportTable> {
  const months = reportMonths(q);
  const r = await targetAchievementReport({ ...months, repId: q.repId, areaId: q.areaId }, null);
  const rows: ReportRow[] = r.rows.map((x) => ({
    month: monthLabel(`${x.month}-01`), code: x.repCode, name: x.repName, area: x.areaName,
    salesTarget: x.salesTarget, sales: x.salesAchieved, salesPercent: x.salesPercent, salesVariance: x.salesVariance,
    collectionTarget: x.collectionTarget, collected: x.collectionAchieved, collectionPercent: x.collectionPercent, collectionVariance: x.collectionVariance,
  }));
  return {
    title, rows, filters: [["Months", monthsText(months)]],
    columns: [
      col("month", "Month"), col("code", "Code"), col("name", "SR / DSR"), col("area", "Area"),
      col("salesTarget", "Sales target (৳)", "money"), col("sales", "Net sales (৳)", "money"), col("salesPercent", "Sales %", "percent"), col("salesVariance", "Over / short (৳)", "money"),
      col("collectionTarget", "Collection target (৳)", "money"), col("collected", "Collected (৳)", "money"), col("collectionPercent", "Collection %", "percent"), col("collectionVariance", "Over / short (৳)", "money"),
    ],
    totals: { month: "Total", salesTarget: r.totals.salesTarget, sales: r.totals.salesAchieved, collectionTarget: r.totals.collectionTarget, collected: r.totals.collectionAchieved },
    notes: [
      "The same figures as SR / DSR → Targets. Area is the SR / DSR's own area.",
      "An SR / DSR without a target is listed with what was achieved, so the totals of target and achievement can cover different people.",
    ],
    fileName: `target-achievement-${months.from}-to-${months.to}`,
  };
}

/** The delivery log of Step 7: masked recipients, no message text. */
export async function deliveryLogReport(title: string, q: ReportQuery): Promise<ReportTable> {
  const range = reportRange(q);
  const m = await messagesForReport({ from: range.from, to: range.to, event: q.event, channel: q.medium, status: q.delivery }, MAX);
  if (m.tooMany) throw tooMany();
  return {
    title, totals: null, filters: [["Period", period(range)]],
    columns: [col("queued", "Queued at"), col("event", "Event"), col("medium", "Sent by"), col("recipient", "Recipient"), col("batch", "Batch"), col("status", "Status"), col("attempts", "Attempts", "qty"), col("sent", "Sent / logged at"), col("error", "Last error")],
    rows: m.rows.map((r) => ({
      queued: formatDateTime(r.createdAt), event: r.eventLabel, medium: r.channel === "SMS" ? "SMS" : "E-mail", recipient: r.recipient, batch: r.batchNo, status: r.statusLabel,
      attempts: String(r.attempts), sent: r.sentAt ? formatDateTime(r.sentAt) : null, error: r.error,
    })),
    notes: ["Newest first, by the day the message was queued. Recipients are masked and the message text is not shown.", "SMS is log-only: “logged” means written to the log, not sent to a phone."],
    fileName: `delivery-log-${range.from}-to-${range.to}`,
  };
}
