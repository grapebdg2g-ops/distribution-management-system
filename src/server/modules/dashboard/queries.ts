import "server-only";
import { SALARY_RESTRICTED, seesSalary } from "../salary/masking";
import { prisma, type Db } from "../../db";
import { addDaysISO, monthStartISO, todayISO } from "@/lib/dates";
import { can, type AuthContext } from "../../auth/session";
import { profitLoss } from "../accounting/statements";
import { ACCOUNTING_APPROVAL_ENTITIES, APPROVAL_LABELS, canDecide } from "../approvals/service";
import type { ApprovalType } from "@/generated/prisma/enums";
import { repBalance } from "../sr/ledger";
import { targetProgress } from "../sr/targets";
import type { TargetProgress } from "@/lib/target-calc";
import { saleDues } from "../sales/dues";
import { moneyStr, sum } from "@/lib/money";

/**
 * Dashboard figures — every number is computed from posted records (sales, journal lines,
 * inventory). Nothing is cached or hardcoded. Decimals are returned as strings.
 *
 * Every query here only reads: no figure is stored, and nothing on the dashboard can write a journal
 * entry or a balance. Sections are computed only for users allowed to see them (plan §M9): sales for
 * sales:VIEW, money and accounting for accounting:VIEW, stock for stock:VIEW, the profile counts per
 * module. A section the user may not see comes back as null, from the API as well as on the page.
 */

export interface DashboardData {
  today: string;
  profile: { retailers: number | null; suppliers: number | null; staff: number | null };
  salesToday: { total: string; cash: string; credit: string; due: string; dueOutstanding: string; invoices: number } | null;
  cashToday: { received: string; paid: string; balance: string } | null;
  overall: { supplierDues: string; supplierAdvances: string; customerDues: string; customerAdvances: string; srBalance: string; commissionPayable: string } | null;
  dailySales: { day: string; total: string }[] | null;
  monthlySales: { month: string; total: string }[] | null;
  progress: { monthToDate: string; previousMonthToDate: string; collectionsMonthToDate: string } | null;
  accountBalances: { id: string; name: string; kind: string; balance: string }[] | null;
  recentTransactions: { id: string; entryNo: string; date: string; source: string; narration: string; amount: string; status: string }[] | null;
  recentSales: { id: string; invoiceNo: string; date: string; customer: string; channel: string; total: string; paymentStatus: string }[] | null;
  topProducts: { id: string; code: string; name: string; qty: string; amount: string }[] | null;
  topRetailers: { id: string; code: string; name: string; invoices: number; amount: string }[] | null;
  lowStock: { rows: { id: string; code: string; name: string; qty: string; minStock: string; unit: string }[]; total: number } | null;
  /** Phase 4 (plan §M9). */
  expensesToday: { total: string; count: number } | null;
  profitMonthToDate: { from: string; to: string; sales: string; grossProfit: string; otherIncome: string; expenses: string; netProfit: string } | null;
  pendingApprovals: { total: number; forYou: number; yours: number; oldest: string | null; byType: { type: string; label: string; count: number }[] } | null;
  /** Phase 5 Step 9 (OD-34): company-wide figures of all SR/DSRs, for sr:VIEW. */
  srMonth: { fieldCash: string; commissionPayable: string; pendingCollections: { count: number; amount: string }; targets: TargetProgress } | null;
  /** Phase 5 (P5-Q5): an SR self-service account sees only its own rep's figures; every other section is null. */
  selfService: { repId: string; repName: string; repCode: string; customers: number; openOrders: number; dueOutstanding: string;
    /** M4: what the rep holds, is owed and has achieved; null without sr:VIEW. */
    own: { fieldCash: string; commissionPayable: string; targets: TargetProgress } | null;
  } | null;
}

type NN<T> = NonNullable<T>;

export async function profileCounts(db: Db = prisma) {
  const [r] = await db.$queryRaw<{ retailers: number; suppliers: number; staff: number }[]>`
    SELECT
      (SELECT count(*) FROM "customers" WHERE "isWalkIn" = false AND "status" = 'ACTIVE')::int AS retailers,
      (SELECT count(*) FROM "suppliers" WHERE "status" = 'ACTIVE')::int AS suppliers,
      (SELECT count(*) FROM "employees" WHERE "status" = 'ACTIVE')::int AS staff`;
  return r;
}

/** Cash = paid in full at sale · Credit = nothing paid at sale · Due = partly paid at sale. */
export async function salesToday(today: string, db: Db = prisma) {
  const [r] = await db.$queryRaw<NN<DashboardData["salesToday"]>[]>`
    SELECT
      COALESCE(SUM("grandTotal"), 0)::text AS total,
      COALESCE(SUM("grandTotal") FILTER (WHERE "paidAtSale" >= "grandTotal"), 0)::text AS cash,
      COALESCE(SUM("grandTotal") FILTER (WHERE "paidAtSale" = 0 AND "grandTotal" > 0), 0)::text AS credit,
      COALESCE(SUM("grandTotal") FILTER (WHERE "paidAtSale" > 0 AND "paidAtSale" < "grandTotal"), 0)::text AS due,
      COALESCE(SUM("grandTotal" - "paidAtSale"), 0)::text AS "dueOutstanding",
      count(*)::int AS invoices
    FROM "sales" WHERE "status" = 'POSTED' AND "date" = ${today}::date`;
  return r;
}

/**
 * Money accounts (cash, bank, bKash, Nagad). Contra transfers between money accounts are excluded
 * from received/paid; reversed entries and their reversals are excluded (they cancel out).
 */
export async function cashToday(today: string, db: Db = prisma) {
  const [r] = await db.$queryRaw<NN<DashboardData["cashToday"]>[]>`
    WITH money AS (SELECT "coaId" AS id FROM "accounts"),
    entries AS (
      SELECT l."journalEntryId" AS id, bool_and(l."accountId" IN (SELECT id FROM money)) AS all_money
      FROM "journal_entry_lines" l
      JOIN "journal_entries" e ON e."id" = l."journalEntryId"
      WHERE l."date" = ${today}::date AND e."status" = 'POSTED' AND e."reversalOfId" IS NULL
      GROUP BY l."journalEntryId"
    )
    SELECT
      COALESCE(SUM(l."debit"), 0)::text AS received,
      COALESCE(SUM(l."credit"), 0)::text AS paid,
      (SELECT COALESCE(SUM(x."debit" - x."credit"), 0) FROM "journal_entry_lines" x
        WHERE x."accountId" IN (SELECT id FROM money) AND x."date" <= ${today}::date)::text AS balance
    FROM "journal_entry_lines" l
    JOIN entries en ON en.id = l."journalEntryId" AND NOT en.all_money
    WHERE l."accountId" IN (SELECT id FROM money)`;
  return r;
}

export async function overallBalances(db: Db = prisma) {
  const [r] = await db.$queryRaw<NN<DashboardData["overall"]>[]>`
    WITH ap AS (
      SELECT l."supplierId", SUM(l."credit" - l."debit") AS bal
      FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
      WHERE c."systemKey" = 'AP' GROUP BY l."supplierId"
    ), ar AS (
      SELECT l."customerId", SUM(l."debit" - l."credit") AS bal
      FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
      WHERE c."systemKey" = 'AR' GROUP BY l."customerId"
    )
    SELECT
      (SELECT COALESCE(SUM(GREATEST(bal, 0)), 0) FROM ap)::text AS "supplierDues",
      (SELECT COALESCE(-SUM(LEAST(bal, 0)), 0) FROM ap)::text AS "supplierAdvances",
      (SELECT COALESCE(SUM(GREATEST(bal, 0)), 0) FROM ar)::text AS "customerDues",
      (SELECT COALESCE(-SUM(LEAST(bal, 0)), 0) FROM ar)::text AS "customerAdvances",
      (SELECT COALESCE(SUM(l."debit" - l."credit"), 0) FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
        WHERE c."systemKey" = 'SR_RECEIVABLE')::text AS "srBalance",
      (SELECT COALESCE(SUM(l."credit" - l."debit"), 0) FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
        WHERE c."systemKey" = 'COMMISSION_PAYABLE')::text AS "commissionPayable"`;
  return r;
}

export async function dailySales(today: string, days = 30, db: Db = prisma) {
  const from = addDaysISO(today, -(days - 1));
  return db.$queryRaw<NN<DashboardData["dailySales"]>>`
    SELECT to_char(d, 'YYYY-MM-DD') AS day, COALESCE(SUM(s."grandTotal"), 0)::text AS total
    FROM generate_series(${from}::date, ${today}::date, interval '1 day') d
    LEFT JOIN "sales" s ON s."date" = d::date AND s."status" = 'POSTED'
    GROUP BY d ORDER BY d`;
}

export async function monthlySales(today: string, months = 12, db: Db = prisma) {
  return db.$queryRaw<NN<DashboardData["monthlySales"]>>`
    SELECT to_char(m, 'YYYY-MM') AS month, COALESCE(SUM(s."grandTotal"), 0)::text AS total
    FROM generate_series(date_trunc('month', ${today}::date) - make_interval(months => ${months - 1}),
                         date_trunc('month', ${today}::date), interval '1 month') m
    LEFT JOIN "sales" s ON date_trunc('month', s."date") = m AND s."status" = 'POSTED' AND s."date" <= ${today}::date
    GROUP BY m ORDER BY m`;
}

/** Sales so far this month against the same days last month, for the whole company (OD-33); targets are in `srMonth`. */
export async function salesProgress(today: string, db: Db = prisma) {
  const monthStart = monthStartISO(today);
  const prevMonthStart = monthStartISO(addDaysISO(monthStart, -1));
  const dayOfMonth = Number(today.slice(8, 10));
  // Same number of days into the previous month (clamped to its length).
  const prevMonthEnd = addDaysISO(monthStart, -1);
  const prevSameDay = addDaysISO(prevMonthStart, Math.min(dayOfMonth, Number(prevMonthEnd.slice(8, 10))) - 1);
  const [r] = await db.$queryRaw<NN<DashboardData["progress"]>[]>`
    SELECT
      (SELECT COALESCE(SUM("grandTotal"), 0) FROM "sales" WHERE "status" = 'POSTED' AND "date" BETWEEN ${monthStart}::date AND ${today}::date)::text AS "monthToDate",
      (SELECT COALESCE(SUM("grandTotal"), 0) FROM "sales" WHERE "status" = 'POSTED' AND "date" BETWEEN ${prevMonthStart}::date AND ${prevSameDay}::date)::text AS "previousMonthToDate",
      (SELECT COALESCE(SUM("amount"), 0) FROM "sales_payments" WHERE "status" = 'POSTED' AND "date" BETWEEN ${monthStart}::date AND ${today}::date)::text AS "collectionsMonthToDate"`;
  return r;
}

export async function accountBalances(today: string, db: Db = prisma) {
  return db.$queryRaw<NN<DashboardData["accountBalances"]>>`
    SELECT a."id", a."name", a."kind"::text AS kind, COALESCE(SUM(l."debit" - l."credit"), 0)::text AS balance
    FROM "accounts" a
    LEFT JOIN "journal_entry_lines" l ON l."accountId" = a."coaId" AND l."date" <= ${today}::date
    WHERE a."isActive" GROUP BY a."id" ORDER BY a."kind", a."name"`;
}

export async function recentTransactions(limit = 8, db: Db = prisma, opts: { maskSalary?: boolean } = {}) {
  if (!opts.maskSalary) {
    return db.$queryRaw<NN<DashboardData["recentTransactions"]>>`
      SELECT "id", "entryNo", to_char("date", 'YYYY-MM-DD') AS date, "source"::text AS source, "narration",
             "totalDebit"::text AS amount, "status"::text AS status
      FROM "journal_entries" ORDER BY "createdAt" DESC LIMIT ${limit}`;
  }
  // Phase 5 Step 6e (S11, P6; plan §4.3): for a viewer without salary:VIEW, salary entries (dms_is_salary_entry) of one
  // date and source collapse into one `Salary — restricted` row with the group's total — no entry number or narration.
  type Row = NN<DashboardData["recentTransactions"]>[number] & { at: Date };
  const [plain, salaryGroups] = await Promise.all([
    db.$queryRaw<Row[]>`
      SELECT "id", "entryNo", to_char("date", 'YYYY-MM-DD') AS date, "source"::text AS source, "narration",
             "totalDebit"::text AS amount, "status"::text AS status, "createdAt" AS at
      FROM "journal_entries"
      WHERE NOT ("source" IN ('SALARY', 'SALARY_PAYMENT', 'REVERSAL') AND dms_is_salary_entry("id"))
      ORDER BY "createdAt" DESC LIMIT ${limit}`,
    db.$queryRaw<Row[]>`
      SELECT 'salary-' || to_char("date", 'YYYY-MM-DD') || '-' || "source"::text AS id, '—' AS "entryNo", to_char("date", 'YYYY-MM-DD') AS date,
             "source"::text AS source, ${SALARY_RESTRICTED} AS narration, SUM("totalDebit")::text AS amount, 'POSTED' AS status, MAX("createdAt") AS at
      FROM "journal_entries"
      WHERE "source" IN ('SALARY', 'SALARY_PAYMENT', 'REVERSAL') AND dms_is_salary_entry("id")
      GROUP BY "date", "source" ORDER BY MAX("createdAt") DESC LIMIT ${limit}`,
  ]);
  return [...plain, ...salaryGroups].sort((x, y) => y.at.getTime() - x.at.getTime()).slice(0, limit).map(({ at: _at, ...r }) => r);
}

export async function recentSales(limit = 8, db: Db = prisma) {
  return db.$queryRaw<NN<DashboardData["recentSales"]>>`
    SELECT s."id", s."invoiceNo", to_char(s."date", 'YYYY-MM-DD') AS date, c."name" AS customer, s."channel"::text AS channel,
           s."grandTotal"::text AS total, s."paymentStatus"::text AS "paymentStatus"
    FROM "sales" s JOIN "customers" c ON c."id" = s."customerId"
    WHERE s."status" = 'POSTED' ORDER BY s."date" DESC, s."postedAt" DESC NULLS LAST LIMIT ${limit}`;
}

export async function topProducts(today: string, limit = 5, db: Db = prisma) {
  return db.$queryRaw<NN<DashboardData["topProducts"]>>`
    SELECT p."id", p."code", p."name", SUM(si."qty")::text AS qty, SUM(si."lineTotal")::text AS amount
    FROM "sale_items" si JOIN "sales" s ON s."id" = si."saleId" JOIN "products" p ON p."id" = si."productId"
    WHERE s."status" = 'POSTED' AND s."date" BETWEEN ${monthStartISO(today)}::date AND ${today}::date
    GROUP BY p."id" ORDER BY SUM(si."lineTotal") DESC LIMIT ${limit}`;
}

export async function topRetailers(today: string, limit = 5, db: Db = prisma) {
  return db.$queryRaw<NN<DashboardData["topRetailers"]>>`
    SELECT c."id", c."code", c."name", count(*)::int AS invoices, SUM(s."grandTotal")::text AS amount
    FROM "sales" s JOIN "customers" c ON c."id" = s."customerId"
    WHERE s."status" = 'POSTED' AND c."isWalkIn" = false AND s."date" BETWEEN ${monthStartISO(today)}::date AND ${today}::date
    GROUP BY c."id" ORDER BY SUM(s."grandTotal") DESC LIMIT ${limit}`;
}

export async function lowStock(limit = 8, db: Db = prisma) {
  const rows = await db.$queryRaw<(NN<DashboardData["lowStock"]>["rows"][number] & { total: number })[]>`
    SELECT p."id", p."code", p."name", COALESCE(i."qtyOnHand", 0)::text AS qty, p."minStock"::text AS "minStock",
           u."shortName" AS unit, count(*) OVER ()::int AS total
    FROM "products" p
    JOIN "units" u ON u."id" = p."unitId"
    LEFT JOIN "inventory" i ON i."productId" = p."id" AND i."warehouseId" = (SELECT "id" FROM "warehouses" WHERE "isDefault" LIMIT 1)
    WHERE p."status" = 'ACTIVE' AND p."minStock" > 0 AND COALESCE(i."qtyOnHand", 0) <= p."minStock"
    ORDER BY COALESCE(i."qtyOnHand", 0) / p."minStock" ASC, p."name" LIMIT ${limit}`;
  return { rows: rows.map((r) => ({ id: r.id, code: r.code, name: r.name, qty: r.qty, minStock: r.minStock, unit: r.unit })), total: rows[0]?.total ?? 0 };
}

/** Posted expenses dated today, from their journal entries (a reversed expense drops out). */
export async function expensesToday(today: string, db: Db = prisma) {
  const [r] = await db.$queryRaw<NN<DashboardData["expensesToday"]>[]>`
    SELECT COALESCE(SUM(e."totalDebit"), 0)::text AS total, count(*)::int AS count
    FROM "journal_entries" e
    WHERE e."source" = 'EXPENSE' AND e."status" = 'POSTED' AND e."date" = ${today}::date`;
  return r;
}

/** Month-to-date profit and loss: the same figures as Accounting → Statements → Profit & loss. */
export async function profitMonthToDate(today: string): Promise<NN<DashboardData["profitMonthToDate"]>> {
  const from = monthStartISO(today);
  const pl = await profitLoss(from, today);
  const total = (key: string) => pl.sections.find((x) => x.key === key)!.total;
  return { from, to: today, sales: total("sales"), grossProfit: pl.grossProfit, otherIncome: total("otherIncome"), expenses: total("expenses"), netProfit: pl.netProfit };
}

/** Pending requests in the Accounting → Approvals inbox, and how many this user may decide. */
export async function pendingAccountingApprovals(auth: AuthContext, db: Db = prisma): Promise<NN<DashboardData["pendingApprovals"]>> {
  const rows = await db.approvalRequest.findMany({
    where: { status: "PENDING", entity: { in: ACCOUNTING_APPROVAL_ENTITIES } },
    select: { type: true, requestedById: true, createdAt: true }, orderBy: { createdAt: "asc" },
  });
  const counts = new Map<ApprovalType, number>();
  for (const r of rows) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
  return {
    total: rows.length,
    forYou: rows.filter((r) => r.requestedById !== auth.user.id && canDecide(auth, r.type)).length,
    yours: rows.filter((r) => r.requestedById === auth.user.id).length,
    oldest: rows[0]?.createdAt.toISOString() ?? null,
    byType: [...counts].map(([type, count]) => ({ type, label: APPROVAL_LABELS[type] ?? type, count })),
  };
}

/** SR & DSR this month: ledger balances (1250, 2300), entries waiting to be posted, and target achievement (B8). */
export async function srMonth(today: string, db: Db = prisma): Promise<NN<DashboardData["srMonth"]>> {
  const [[bal], [pending], targets] = await Promise.all([
    db.$queryRaw<{ fieldCash: string; commissionPayable: string }[]>`
      SELECT COALESCE(SUM(l."debit" - l."credit") FILTER (WHERE c."systemKey" = 'SR_RECEIVABLE'), 0)::text AS "fieldCash",
             COALESCE(SUM(l."credit" - l."debit") FILTER (WHERE c."systemKey" = 'COMMISSION_PAYABLE'), 0)::text AS "commissionPayable"
      FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
      WHERE c."systemKey" IN ('SR_RECEIVABLE', 'COMMISSION_PAYABLE')`,
    db.$queryRaw<{ count: number; amount: string }[]>`
      SELECT count(*)::int AS count, COALESCE(SUM("amount"), 0)::text AS amount FROM "field_collections" WHERE "status" = 'PENDING'`,
    targetProgress(today.slice(0, 7), null),
  ]);
  return { fieldCash: moneyStr(bal.fieldCash), commissionPayable: moneyStr(bal.commissionPayable), pendingCollections: { count: pending.count, amount: moneyStr(pending.amount) }, targets };
}

/** Which dashboard sections a user may see. */
export function dashboardScope(auth: AuthContext) {
  return {
    sales: can(auth, "sales", "VIEW"),
    accounts: can(auth, "accounting", "VIEW"),
    stock: can(auth, "stock", "VIEW"),
    customers: can(auth, "customers", "VIEW"),
    suppliers: can(auth, "suppliers", "VIEW"),
    staff: can(auth, "staff", "VIEW"),
    sr: can(auth, "sr", "VIEW"),
  };
}

const none = Promise.resolve(null);

/** The SR self-service summary: own assigned customers, their open orders and their outstanding invoice dues. */
async function selfServiceSummary(repId: string, today: string, seesSr: boolean, db: Db): Promise<NN<DashboardData["selfService"]>> {
  const rep = await db.salesRepresentative.findUniqueOrThrow({ where: { id: repId }, include: { employee: { select: { name: true } } } });
  const mine = { customer: { assignments: { some: { repId, endedAt: null } } } };
  const [customers, openOrders, ids] = await Promise.all([
    db.customerRepAssignment.count({ where: { repId, endedAt: null } }),
    db.salesOrder.count({ where: { ...mine, status: { in: ["DRAFT", "CONFIRMED", "PARTIALLY_INVOICED"] } } }),
    db.customerRepAssignment.findMany({ where: { repId, endedAt: null }, select: { customerId: true } }),
  ]);
  const dues = ids.length ? await saleDues(db, { onlyOpen: true, customerIds: ids.map((x) => x.customerId) }) : [];
  const own = seesSr ? await Promise.all([
    repBalance(db, repId, "SR_RECEIVABLE"), repBalance(db, repId, "COMMISSION_PAYABLE"), targetProgress(today.slice(0, 7), { repId }),
  ]).then(([cash, commission, targets]) => ({ fieldCash: moneyStr(cash), commissionPayable: moneyStr(commission), targets })) : null;
  return { repId, repName: rep.employee.name, repCode: rep.code, customers, openOrders, dueOutstanding: moneyStr(sum(dues.map((d) => d.due))), own };
}

export async function getDashboard(auth: AuthContext, today = todayISO(), db: Db = prisma): Promise<DashboardData> {
  if (auth.selfServiceRepId) {
    return {
      today, profile: { retailers: null, suppliers: null, staff: null }, salesToday: null, cashToday: null, overall: null, dailySales: null, monthlySales: null,
      progress: null, accountBalances: null, recentTransactions: null, recentSales: null, topProducts: null, topRetailers: null, lowStock: null,
      expensesToday: null, profitMonthToDate: null, pendingApprovals: null, srMonth: null,
      selfService: await selfServiceSummary(auth.selfServiceRepId, today, can(auth, "sr", "VIEW"), db),
    };
  }
  const sc = dashboardScope(auth);
  const when = <T,>(ok: boolean, f: () => Promise<T>): Promise<T | null> => (ok ? f() : none);
  const [profile, st, ct, overall, ds, ms, progress, ab, rt, rs, tp, tr, ls, et, pl, pa, sr] = await Promise.all([
    when(sc.customers || sc.suppliers || sc.staff, () => profileCounts(db)),
    when(sc.sales, () => salesToday(today, db)), when(sc.accounts, () => cashToday(today, db)), when(sc.accounts, () => overallBalances(db)),
    when(sc.sales, () => dailySales(today, 30, db)), when(sc.sales, () => monthlySales(today, 12, db)), when(sc.sales, () => salesProgress(today, db)),
    when(sc.accounts, () => accountBalances(today, db)), when(sc.accounts, () => recentTransactions(8, db, { maskSalary: !seesSalary(auth) })),
    when(sc.sales, () => recentSales(8, db)), when(sc.sales, () => topProducts(today, 5, db)), when(sc.sales, () => topRetailers(today, 5, db)),
    when(sc.stock, () => lowStock(8, db)),
    when(sc.accounts, () => expensesToday(today, db)), when(sc.accounts, () => profitMonthToDate(today)),
    when(sc.accounts, () => pendingAccountingApprovals(auth, db)), when(sc.sr, () => srMonth(today, db)),
  ]);
  return {
    today,
    profile: {
      retailers: sc.customers ? profile!.retailers : null,
      suppliers: sc.suppliers ? profile!.suppliers : null,
      staff: sc.staff ? profile!.staff : null,
    },
    salesToday: st, cashToday: ct, overall, dailySales: ds, monthlySales: ms, progress,
    accountBalances: ab, recentTransactions: rt, recentSales: rs, topProducts: tp, topRetailers: tr, lowStock: ls,
    expensesToday: et, profitMonthToDate: pl, pendingApprovals: pa, srMonth: sr, selfService: null,
  };
}
