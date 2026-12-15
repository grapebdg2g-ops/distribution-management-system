import "server-only";
import { prisma, type Db } from "../../db";
import { addDaysISO, monthStartISO, todayISO } from "@/lib/dates";

/**
 * Dashboard figures — every number is computed from posted records (sales, journal lines,
 * inventory). Nothing is cached or hardcoded. Decimals are returned as strings.
 */

export interface DashboardData {
  today: string;
  profile: { retailers: number; suppliers: number; staff: number };
  salesToday: { total: string; cash: string; credit: string; due: string; dueOutstanding: string; invoices: number };
  cashToday: { received: string; paid: string; balance: string };
  overall: { supplierDues: string; supplierAdvances: string; customerDues: string; customerAdvances: string; srBalance: string; commissionPayable: string };
  dailySales: { day: string; total: string }[];
  monthlySales: { month: string; total: string }[];
  progress: { monthToDate: string; previousMonthToDate: string; target: string; collectionsMonthToDate: string };
  accountBalances: { id: string; name: string; kind: string; balance: string }[];
  recentTransactions: { id: string; entryNo: string; date: string; source: string; narration: string; amount: string; status: string }[];
  recentSales: { id: string; invoiceNo: string; date: string; customer: string; channel: string; total: string; paymentStatus: string }[];
  topProducts: { id: string; code: string; name: string; qty: string; amount: string }[];
  topRetailers: { id: string; code: string; name: string; invoices: number; amount: string }[];
  lowStock: { rows: { id: string; code: string; name: string; qty: string; minStock: string; unit: string }[]; total: number };
}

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
  const [r] = await db.$queryRaw<DashboardData["salesToday"][]>`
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
  const [r] = await db.$queryRaw<DashboardData["cashToday"][]>`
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
  const [r] = await db.$queryRaw<DashboardData["overall"][]>`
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
  return db.$queryRaw<DashboardData["dailySales"]>`
    SELECT to_char(d, 'YYYY-MM-DD') AS day, COALESCE(SUM(s."grandTotal"), 0)::text AS total
    FROM generate_series(${from}::date, ${today}::date, interval '1 day') d
    LEFT JOIN "sales" s ON s."date" = d::date AND s."status" = 'POSTED'
    GROUP BY d ORDER BY d`;
}

export async function monthlySales(today: string, months = 12, db: Db = prisma) {
  return db.$queryRaw<DashboardData["monthlySales"]>`
    SELECT to_char(m, 'YYYY-MM') AS month, COALESCE(SUM(s."grandTotal"), 0)::text AS total
    FROM generate_series(date_trunc('month', ${today}::date) - make_interval(months => ${months - 1}),
                         date_trunc('month', ${today}::date), interval '1 month') m
    LEFT JOIN "sales" s ON date_trunc('month', s."date") = m AND s."status" = 'POSTED' AND s."date" <= ${today}::date
    GROUP BY m ORDER BY m`;
}

export async function salesProgress(today: string, db: Db = prisma) {
  const monthStart = monthStartISO(today);
  const prevMonthStart = monthStartISO(addDaysISO(monthStart, -1));
  const dayOfMonth = Number(today.slice(8, 10));
  // Same number of days into the previous month (clamped to its length).
  const prevMonthEnd = addDaysISO(monthStart, -1);
  const prevSameDay = addDaysISO(prevMonthStart, Math.min(dayOfMonth, Number(prevMonthEnd.slice(8, 10))) - 1);
  const monthEnd = addDaysISO(monthStartISO(addDaysISO(monthStart, 32)), -1);
  const [r] = await db.$queryRaw<DashboardData["progress"][]>`
    SELECT
      (SELECT COALESCE(SUM("grandTotal"), 0) FROM "sales" WHERE "status" = 'POSTED' AND "date" BETWEEN ${monthStart}::date AND ${today}::date)::text AS "monthToDate",
      (SELECT COALESCE(SUM("grandTotal"), 0) FROM "sales" WHERE "status" = 'POSTED' AND "date" BETWEEN ${prevMonthStart}::date AND ${prevSameDay}::date)::text AS "previousMonthToDate",
      (SELECT COALESCE(SUM("salesTarget"), 0) FROM "sales_targets" WHERE "periodStart" <= ${monthEnd}::date AND "periodEnd" >= ${monthStart}::date)::text AS target,
      (SELECT COALESCE(SUM("amount"), 0) FROM "sales_payments" WHERE "status" = 'POSTED' AND "date" BETWEEN ${monthStart}::date AND ${today}::date)::text AS "collectionsMonthToDate"`;
  return r;
}

export async function accountBalances(today: string, db: Db = prisma) {
  return db.$queryRaw<DashboardData["accountBalances"]>`
    SELECT a."id", a."name", a."kind"::text AS kind, COALESCE(SUM(l."debit" - l."credit"), 0)::text AS balance
    FROM "accounts" a
    LEFT JOIN "journal_entry_lines" l ON l."accountId" = a."coaId" AND l."date" <= ${today}::date
    WHERE a."isActive" GROUP BY a."id" ORDER BY a."kind", a."name"`;
}

export async function recentTransactions(limit = 8, db: Db = prisma) {
  return db.$queryRaw<DashboardData["recentTransactions"]>`
    SELECT "id", "entryNo", to_char("date", 'YYYY-MM-DD') AS date, "source"::text AS source, "narration",
           "totalDebit"::text AS amount, "status"::text AS status
    FROM "journal_entries" ORDER BY "createdAt" DESC LIMIT ${limit}`;
}

export async function recentSales(limit = 8, db: Db = prisma) {
  return db.$queryRaw<DashboardData["recentSales"]>`
    SELECT s."id", s."invoiceNo", to_char(s."date", 'YYYY-MM-DD') AS date, c."name" AS customer, s."channel"::text AS channel,
           s."grandTotal"::text AS total, s."paymentStatus"::text AS "paymentStatus"
    FROM "sales" s JOIN "customers" c ON c."id" = s."customerId"
    WHERE s."status" = 'POSTED' ORDER BY s."date" DESC, s."postedAt" DESC NULLS LAST LIMIT ${limit}`;
}

export async function topProducts(today: string, limit = 5, db: Db = prisma) {
  return db.$queryRaw<DashboardData["topProducts"]>`
    SELECT p."id", p."code", p."name", SUM(si."qty")::text AS qty, SUM(si."lineTotal")::text AS amount
    FROM "sale_items" si JOIN "sales" s ON s."id" = si."saleId" JOIN "products" p ON p."id" = si."productId"
    WHERE s."status" = 'POSTED' AND s."date" BETWEEN ${monthStartISO(today)}::date AND ${today}::date
    GROUP BY p."id" ORDER BY SUM(si."lineTotal") DESC LIMIT ${limit}`;
}

export async function topRetailers(today: string, limit = 5, db: Db = prisma) {
  return db.$queryRaw<DashboardData["topRetailers"]>`
    SELECT c."id", c."code", c."name", count(*)::int AS invoices, SUM(s."grandTotal")::text AS amount
    FROM "sales" s JOIN "customers" c ON c."id" = s."customerId"
    WHERE s."status" = 'POSTED' AND c."isWalkIn" = false AND s."date" BETWEEN ${monthStartISO(today)}::date AND ${today}::date
    GROUP BY c."id" ORDER BY SUM(s."grandTotal") DESC LIMIT ${limit}`;
}

export async function lowStock(limit = 8, db: Db = prisma) {
  const rows = await db.$queryRaw<(DashboardData["lowStock"]["rows"][number] & { total: number })[]>`
    SELECT p."id", p."code", p."name", COALESCE(i."qtyOnHand", 0)::text AS qty, p."minStock"::text AS "minStock",
           u."shortName" AS unit, count(*) OVER ()::int AS total
    FROM "products" p
    JOIN "units" u ON u."id" = p."unitId"
    LEFT JOIN "inventory" i ON i."productId" = p."id" AND i."warehouseId" = (SELECT "id" FROM "warehouses" WHERE "isDefault" LIMIT 1)
    WHERE p."status" = 'ACTIVE' AND p."minStock" > 0 AND COALESCE(i."qtyOnHand", 0) <= p."minStock"
    ORDER BY COALESCE(i."qtyOnHand", 0) / p."minStock" ASC, p."name" LIMIT ${limit}`;
  return { rows: rows.map((r) => ({ id: r.id, code: r.code, name: r.name, qty: r.qty, minStock: r.minStock, unit: r.unit })), total: rows[0]?.total ?? 0 };
}

export async function getDashboard(today = todayISO(), db: Db = prisma): Promise<DashboardData> {
  const [profile, st, ct, overall, ds, ms, progress, ab, rt, rs, tp, tr, ls] = await Promise.all([
    profileCounts(db), salesToday(today, db), cashToday(today, db), overallBalances(db), dailySales(today, 30, db),
    monthlySales(today, 12, db), salesProgress(today, db), accountBalances(today, db), recentTransactions(8, db),
    recentSales(8, db), topProducts(today, 5, db), topRetailers(today, 5, db), lowStock(8, db),
  ]);
  return {
    today, profile, salesToday: st, cashToday: ct, overall, dailySales: ds, monthlySales: ms, progress,
    accountBalances: ab, recentTransactions: rt, recentSales: rs, topProducts: tp, topRetailers: tr, lowStock: ls,
  };
}
