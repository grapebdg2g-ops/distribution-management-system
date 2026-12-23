import "server-only";
import { prisma, Prisma } from "../../db";
import { D, dec, moneyStr } from "@/lib/money";
import type { ReportRow, ReportTable } from "../../reports/types";
import { reportRange, type ReportQuery } from "./filters";
import { byName, col, period, totalRow } from "./table";

/** Collections (plan §4): posted receipts by the SR/DSR credited or by the account the money went into. */
export async function collectionsReport(group: "rep" | "account", title: string, q: ReportQuery): Promise<ReportTable> {
  const range = reportRange(q);
  const w: Prisma.Sql[] = [Prisma.sql`p."status" = 'POSTED'`, Prisma.sql`p."date" BETWEEN ${range.from}::date AND ${range.to}::date`];
  if (q.repId) w.push(Prisma.sql`p."collectedByRepId" = ${q.repId}`);
  if (q.accountId) w.push(Prisma.sql`p."moneyAccountId" = ${q.accountId}`);
  const [key, code, name] = group === "rep"
    ? [Prisma.sql`COALESCE(r."id", '')`, Prisma.sql`r."code"`, Prisma.sql`COALESCE(e."name", 'No SR / DSR')`]
    : [Prisma.sql`COALESCE(a."id", '')`, Prisma.sql`NULL::text`, Prisma.sql`COALESCE(a."name", 'SR / DSR (field collection)')`];
  const raw = await prisma.$queryRaw<{ code: string | null; name: string; receipts: string; atSale: string; later: string; field: string; total: string }[]>`
    SELECT ${key} AS "key", ${code} AS "code", ${name} AS "name", COUNT(*)::text AS receipts,
      COALESCE(SUM(p."amount") FILTER (WHERE p."atSaleId" IS NOT NULL), 0)::text AS "atSale",
      COALESCE(SUM(p."amount") FILTER (WHERE p."atSaleId" IS NULL AND p."moneyAccountId" IS NOT NULL), 0)::text AS "later",
      COALESCE(SUM(p."amount") FILTER (WHERE p."atSaleId" IS NULL AND p."moneyAccountId" IS NULL), 0)::text AS "field",
      SUM(p."amount")::text AS total
    FROM "sales_payments" p LEFT JOIN "accounts" a ON a."id" = p."moneyAccountId"
    LEFT JOIN "sales_representatives" r ON r."id" = p."collectedByRepId" LEFT JOIN "employees" e ON e."id" = r."employeeId"
    WHERE ${Prisma.join(w, " AND ")} GROUP BY 1, 2, 3`;
  const rows: ReportRow[] = raw.map((r) => ({ code: r.code, name: r.name, receipts: r.receipts, atSale: moneyStr(r.atSale), later: moneyStr(r.later), field: moneyStr(r.field), total: moneyStr(r.total) }));
  rows.sort((a, b) => dec(b.total!).cmp(dec(a.total!)) || byName(a, b));
  const columns = [
    ...(group === "rep" ? [col("code", "Code")] : []), col("name", group === "rep" ? "SR / DSR" : "Account"), col("receipts", "Receipts", "qty"),
    col("atSale", "Paid at sale (৳)", "money"), col("later", "Later, to an account (৳)", "money"), col("field", "Field, held by SR (৳)", "money"), col("total", "Collected (৳)", "money"),
  ];
  return {
    title, columns, rows, totals: totalRow(rows, columns, ["receipts"]), filters: [["Period", period(range)]],
    notes: [
      "Posted receipts by receipt date. A reversed receipt is left out, as in the collections register. Refunds of sales returns are not taken off.",
      group === "rep" ? "SR / DSR is the one credited on the receipt: the customer's SR / DSR when it was posted." : "A field collection is held by the SR / DSR until it is deposited; the deposit into an account is not counted again here.",
    ],
    fileName: `collections-by-${group}-${range.from}-to-${range.to}`,
  };
}

/** Field collections against deposits: the SR/DSR Receivable ledger of each rep, so opening + movements = closing. */
export async function fieldCashReport(title: string, q: ReportQuery): Promise<ReportTable> {
  const range = reportRange(q);
  const raw = await prisma.$queryRaw<{ repId: string; code: string; name: string; kind: string; amount: string }[]>`
    SELECT l."salesRepId" AS "repId", r."code", e."name",
      CASE WHEN l."date" < ${range.from}::date THEN 'opening' ELSE COALESCE(o."source", j."source")::text END AS kind,
      SUM(l."debit" - l."credit")::text AS amount
    FROM "journal_entry_lines" l
    JOIN "chart_of_accounts" c ON c."id" = l."accountId" AND c."systemKey" = 'SR_RECEIVABLE'
    JOIN "journal_entries" j ON j."id" = l."journalEntryId" LEFT JOIN "journal_entries" o ON o."id" = j."reversalOfId"
    JOIN "sales_representatives" r ON r."id" = l."salesRepId" JOIN "employees" e ON e."id" = r."employeeId"
    WHERE l."date" <= ${range.to}::date ${q.repId ? Prisma.sql`AND l."salesRepId" = ${q.repId}` : Prisma.empty}
    GROUP BY 1, 2, 3, 4`;
  const named = new Set(["opening", "SR_COLLECTION", "SR_DEPOSIT", "SR_WRITE_OFF", "COMMISSION_OFFSET"]);
  const rows: ReportRow[] = [...Map.groupBy(raw, (r) => r.repId).values()].map((list) => {
    const of = (pick: (kind: string) => boolean) => list.filter((x) => pick(x.kind)).reduce((a, x) => a.plus(dec(x.amount)), new D(0));
    return {
      code: list[0].code, name: list[0].name, opening: moneyStr(of((k) => k === "opening")), collected: moneyStr(of((k) => k === "SR_COLLECTION")),
      deposited: moneyStr(of((k) => k === "SR_DEPOSIT").neg()), writtenOff: moneyStr(of((k) => k === "SR_WRITE_OFF").neg()), offset: moneyStr(of((k) => k === "COMMISSION_OFFSET").neg()),
      other: moneyStr(of((k) => !named.has(k))), closing: moneyStr(of(() => true)),
    };
  }).sort(byName);
  const columns = [
    col("code", "Code"), col("name", "SR / DSR"), col("opening", "Held at start (৳)", "money"), col("collected", "Collected (৳)", "money"), col("deposited", "Deposited (৳)", "money"),
    col("writtenOff", "Written off (৳)", "money"), col("offset", "Offset by commission (৳)", "money"),
    ...(rows.some((r) => !dec(r.other!).isZero()) ? [col("other", "Other (৳)", "money")] : []), col("closing", "Held at end (৳)", "money"),
  ];
  return {
    title, columns, rows, totals: totalRow(rows, columns), filters: [["Period", period(range)]],
    notes: [
      "From the SR / DSR Receivable ledger: held at start + collected − deposited − written off − offset = held at end.",
      "A reversal counts on its own date and is taken off the column of the document it reverses.",
    ],
    fileName: `field-cash-${range.from}-to-${range.to}`,
  };
}
