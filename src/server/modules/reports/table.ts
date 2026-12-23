import "server-only";
import { D, dec, moneyStr } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import type { ColumnType, ReportColumn, ReportRow } from "../../reports/types";

/** Small shared pieces of the report builders. */
export const period = (r: { from: string; to: string }) => `${formatDate(r.from)} to ${formatDate(r.to)}`;
export const sumOf = (rows: ReportRow[], key: string) => moneyStr(rows.reduce((a, r) => a.plus(dec(r[key] ?? "0")), new D(0)));
export const col = (key: string, label: string, type: ColumnType = "text"): ReportColumn => ({ key, label, type });
/** Total row: "Total" in the first column, sums of money columns; counts are summed only when named. */
export function totalRow(rows: ReportRow[], columns: ReportColumn[], counts: string[] = []): ReportRow {
  const out: ReportRow = { [columns[0].key]: "Total" };
  for (const c of columns) {
    if (c.type === "money") out[c.key] = sumOf(rows, c.key);
    else if (counts.includes(c.key)) out[c.key] = rows.reduce((a, r) => a.plus(dec(r[c.key] ?? "0")), new D(0)).toString();
  }
  return out;
}
export const byName = (a: ReportRow, b: ReportRow) => (a.name ?? "").localeCompare(b.name ?? "") || (a.code ?? "").localeCompare(b.code ?? "");
