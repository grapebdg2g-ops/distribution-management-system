/**
 * One report result feeds every output — screen, CSV, XLSX, PDF and print (Phase 5 M5, docs/PHASE5_STEP8_PLAN.md §5).
 * Values are decimal strings or text, never JavaScript floats.
 */
import { formatNumber } from "@/lib/money";

export type ColumnType = "text" | "qty" | "money" | "cost" | "percent";
export interface ReportColumn { key: string; label: string; type: ColumnType }
export type ReportRow = Record<string, string | null>;
/** A further table of the same report, printed under the first one in every file (e.g. the salary structures of an employee). */
export interface ReportSection { title: string; columns: ReportColumn[]; rows: ReportRow[] }
export interface ReportTable {
  title: string;
  /** Filters in words, for the header of every output. */
  filters: [string, string][];
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: ReportRow | null;
  /** Indexes of rows printed bold in files: headings and subtotals of a statement. */
  strong?: number[];
  more?: ReportSection[];
  /** Explanations shown under the report and in every output. */
  notes: string[];
  /** Base of the download's file name. */
  fileName: string;
}
export interface ReportStamp { company: string; by: string; at: string }

export const isNumeric = (t: ColumnType) => t !== "text";

/** A value as people read it (screen, print and PDF): grouped digits, money with two decimals. */
export function displayValue(v: string | null | undefined, type: ColumnType): string {
  if (v === null || v === undefined || v === "") return "";
  if (type === "text" || !/^-?\d+(\.\d+)?$/.test(v)) return v;
  if (type === "money") return formatNumber(v, 2);
  if (type === "cost") return formatNumber(v, 4).replace(/0{1,2}$/, ""); // unit cost: 2 to 4 decimals
  if (type === "percent") return formatNumber(v, /\.\d{2,}$/.test(v) ? 2 : 1); // as many decimals as the report works with
  return formatNumber(v, 3).replace(/\.?0+$/, "");
}
