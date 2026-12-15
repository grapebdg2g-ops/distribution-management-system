import "server-only";
import Papa from "papaparse";
import { readSheet } from "read-excel-file/node";
import { AppError } from "../../errors";
import { IMPORT_LIMITS, IMPORT_SPECS, normalizeHeader, type ImportTypeKey } from "@/lib/imports";

export interface ParsedSheet {
  rows: { row: number; raw: Record<string, string> }[];
  unknownHeaders: string[];
}

const bad = (msg: string) => new AppError("VALIDATION_ERROR", msg, { fieldErrors: { file: [msg] } });

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  return String(v).trim();
}

/** Read the first sheet of an .xlsx or a .csv into header-keyed rows (all values as trimmed text). */
export async function parseSpreadsheet(type: ImportTypeKey, fileName: string, buf: Buffer): Promise<ParsedSheet> {
  if (!buf.length) throw bad("The file is empty");
  if (buf.length > IMPORT_LIMITS.maxBytes) throw bad("The file is larger than 5 MB");
  const lower = fileName.toLowerCase();
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b; // "PK": xlsx is a zip archive
  let grid: string[][];
  if (lower.endsWith(".xlsx")) {
    if (!isZip) throw bad("This is not a valid .xlsx file");
    try {
      const data = await readSheet(buf, 1, { parseNumber: (s: string) => s });
      grid = data.map((r) => r.map(cellText));
    } catch {
      throw bad("The Excel file could not be read. Save it as .xlsx (Excel Workbook) or .csv and try again.");
    }
  } else if (lower.endsWith(".csv")) {
    if (isZip) throw bad("This looks like an Excel file: rename it to .xlsx");
    const text = buf.toString("utf8").replace(/^﻿/, "");
    const res = Papa.parse<string[]>(text, { skipEmptyLines: "greedy" });
    if (res.errors.some((e) => e.type === "Quotes")) throw bad(`CSV quoting error near row ${(res.errors[0].row ?? 0) + 1}`);
    grid = res.data.map((r) => r.map(cellText));
  } else {
    throw bad("Upload an .xlsx or .csv file");
  }

  const spec = IMPORT_SPECS[type];
  const headerIdx = grid.findIndex((r) => r.some((c) => c !== ""));
  if (headerIdx < 0) throw bad("The file has no header row");
  const headers = grid[headerIdx].map((h) => normalizeHeader(h));
  const byNorm = new Map(spec.columns.flatMap((c) => [[normalizeHeader(c.header), c.key], [normalizeHeader(c.key), c.key]] as const));
  const keys = headers.map((h) => byNorm.get(h) ?? null);
  const missing = spec.columns.filter((c) => c.required && !keys.includes(c.key)).map((c) => c.header);
  if (missing.length) throw bad(`Missing required column(s): ${missing.join(", ")}. Download the template for the exact headers.`);
  const dupCols = keys.filter((k, i) => k && keys.indexOf(k) !== i);
  if (dupCols.length) throw bad(`Column appears twice: ${dupCols.join(", ")}`);

  const rows: ParsedSheet["rows"] = [];
  for (let i = headerIdx + 1; i < grid.length; i++) {
    const cells = grid[i];
    if (!cells.some((c) => c !== "")) continue;
    const raw: Record<string, string> = {};
    keys.forEach((k, j) => { if (k) raw[k] = cells[j] ?? ""; });
    rows.push({ row: i + 1, raw });
  }
  if (!rows.length) throw bad("The file has a header but no data rows");
  if (rows.length > IMPORT_LIMITS.maxRows) throw bad(`At most ${IMPORT_LIMITS.maxRows} rows per file; split it into smaller files`);
  return { rows, unknownHeaders: grid[headerIdx].filter((_, j) => !keys[j] && grid[headerIdx][j] !== "") };
}
