import "server-only";
import { csvLine } from "@/lib/imports";

/** CSV download (UTF-8 with BOM so Excel opens ৳ and Bangla text correctly). */
export function csvResponse(fileName: string, rows: (string | number | null | undefined)[][]) {
  const body = "﻿" + rows.map((r) => csvLine(r.map((c) => (c === null || c === undefined ? "" : String(c))))).join("\r\n") + "\r\n";
  return new Response(body, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${fileName.replace(/[^\w.-]/g, "_")}"`, "Cache-Control": "no-store" },
  });
}
