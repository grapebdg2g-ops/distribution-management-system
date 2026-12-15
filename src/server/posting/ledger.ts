import "server-only";
import type { Db } from "../db";
import { dec, type Dec } from "@/lib/money";

/**
 * Read-side ledger queries. Balances are ALWAYS derived from journal lines.
 * Sign convention: debit-normal accounts return Dr − Cr; credit-normal return Cr − Dr.
 */
export async function accountBalance(db: Db, accountId: string, asOfISO?: string): Promise<Dec> {
  const rows = await db.$queryRaw<{ bal: string | null }[]>`
    SELECT CASE WHEN c."normalBalance" = 'DEBIT' THEN COALESCE(SUM(l."debit" - l."credit"), 0)
                ELSE COALESCE(SUM(l."credit" - l."debit"), 0) END::text AS bal
    FROM "chart_of_accounts" c
    LEFT JOIN "journal_entry_lines" l ON l."accountId" = c."id" ${asOfISO ? dbDateFilter(asOfISO) : emptySql}
    WHERE c."id" = ${accountId}
    GROUP BY c."normalBalance"`;
  return dec(rows[0]?.bal ?? 0);
}

/** Customer balance on AR: positive = customer owes us (due), negative = advance / credit balance. */
export async function customerBalance(db: Db, customerId: string): Promise<Dec> {
  const rows = await db.$queryRaw<{ bal: string }[]>`
    SELECT COALESCE(SUM(l."debit" - l."credit"), 0)::text AS bal
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
    WHERE c."systemKey" = 'AR' AND l."customerId" = ${customerId}`;
  return dec(rows[0]?.bal ?? 0);
}

/** Supplier balance on AP: positive = we owe the supplier, negative = advance paid. */
export async function supplierBalance(db: Db, supplierId: string): Promise<Dec> {
  const rows = await db.$queryRaw<{ bal: string }[]>`
    SELECT COALESCE(SUM(l."credit" - l."debit"), 0)::text AS bal
    FROM "journal_entry_lines" l JOIN "chart_of_accounts" c ON c."id" = l."accountId"
    WHERE c."systemKey" = 'AP' AND l."supplierId" = ${supplierId}`;
  return dec(rows[0]?.bal ?? 0);
}

/** Trial balance totals; Σ debit must equal Σ credit. */
export async function trialBalanceTotals(db: Db): Promise<{ debit: Dec; credit: Dec }> {
  const rows = await db.$queryRaw<{ dr: string; cr: string }[]>`
    SELECT COALESCE(SUM("debit"),0)::text AS dr, COALESCE(SUM("credit"),0)::text AS cr FROM "journal_entry_lines"`;
  return { debit: dec(rows[0].dr), credit: dec(rows[0].cr) };
}

import { Prisma } from "@/generated/prisma/client";
const emptySql = Prisma.empty;
function dbDateFilter(asOfISO: string) {
  return Prisma.sql`AND l."date" <= ${asOfISO}::date`;
}
