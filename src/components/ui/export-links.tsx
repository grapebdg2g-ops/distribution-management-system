import { Download } from "lucide-react";
import { EXPORT_LIMITS } from "@/lib/export-limits";

/** Excel, PDF and CSV buttons of a report (server component). A format that takes fewer rows than there are is named instead (OD-29). */
export function ExportLinks({ href, rows, csvLabel = "Export CSV", note = true }: { href: string; rows: number; csvLabel?: string; note?: boolean }) {
  const over = rows > EXPORT_LIMITS.pdf;
  const all = rows > EXPORT_LIMITS.csv;
  return (
    <>
      {([["xlsx", "Excel"], ["pdf", "PDF"], ["csv", csvLabel]] as const).filter(([f]) => rows <= EXPORT_LIMITS[f]).map(([f, label]) => (
        <a key={f} href={`${href}${href.includes("?") ? "&" : "?"}format=${f}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50 print:hidden"><Download className="h-4 w-4" />{label}</a>
      ))}
      {note && over && <span className="self-center text-xs text-zinc-500 print:hidden">{all ? `Files take at most ${EXPORT_LIMITS.csv.toLocaleString("en-US")} rows; choose fewer.` : `PDF takes at most ${EXPORT_LIMITS.pdf.toLocaleString("en-US")} rows; choose fewer or use Excel.`}</span>}
    </>
  );
}
