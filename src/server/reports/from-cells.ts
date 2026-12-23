import type { ColumnType, ReportColumn, ReportRow } from "./types";

/**
 * The older reports (Phase 3 registers, Phase 4 statements, salary reports) build their CSV as rows of cells. Their Excel and PDF
 * files are made from those same cells, so the three files cannot differ (docs/PHASE5_STEP8_PLAN.md §5).
 */
export type Cell = string | number | null | undefined;
export type Cells = Cell[][];

const TYPE: Record<string, ColumnType> = { t: "text", m: "money", q: "qty", p: "percent" };

/** Columns from the CSV's heading row and one letter per column: t text, m money, q quantity, p percent. */
export const columnsOf = (labels: Cell[], types: string): ReportColumn[] =>
  labels.map((label, i) => ({ key: `c${i}`, label: String(label ?? "") + (types[i] === "m" ? " (৳)" : ""), type: TYPE[types[i]] }));

export const rowOf = (cells: Cell[]): ReportRow => Object.fromEntries(cells.map((c, i) => [`c${i}`, c === null || c === undefined ? null : String(c)]));

/** Headings (a single cell) and subtotals of a statement: no account code, and one of these names. */
const SUBTOTAL = /^(Total\b|Gross profit$|Net profit$|Net cash from |Net change$|Opening cash, |Closing cash, |Opening balance$)/;

/** Rows of a statement without a heading row (Code, Account, Amount): blank rows left out, headings and subtotals bold. */
export function statementRows(cells: Cells): { rows: ReportRow[]; strong: number[] } {
  const rows: ReportRow[] = [];
  const strong: number[] = [];
  for (const r of cells) {
    if (!r.length) continue;
    if (r.length === 1) { strong.push(rows.length); rows.push(rowOf(["", r[0], ""])); continue; }
    if (!r[0] && r.some((c) => typeof c === "string" && SUBTOTAL.test(c))) strong.push(rows.length);
    rows.push(rowOf(r));
  }
  return { rows, strong };
}
