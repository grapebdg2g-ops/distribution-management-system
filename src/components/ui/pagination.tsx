import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";

export function Pagination({ page, pageCount, total, pageSize, params, basePath }: {
  page: number; pageCount: number; total: number; pageSize: number; params: Record<string, string | undefined>; basePath: string;
}) {
  const href = (p: number) => {
    const qs = new URLSearchParams(Object.entries({ ...params, page: String(p) }).filter(([, v]) => v) as [string, string][]);
    return `${basePath}?${qs}`;
  };
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  const btn = "inline-flex h-8 items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 text-sm text-zinc-700 hover:bg-zinc-50";
  return (
    <nav className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 px-4 py-3 text-sm text-zinc-600" aria-label="Pagination">
      <span className="num">Showing {from}–{to} of {total}</span>
      <div className="flex items-center gap-2">
        {page > 1 ? <Link className={btn} href={href(page - 1)}><ChevronLeft className="h-4 w-4" />Previous</Link> : <span className={cn(btn, "opacity-50")}><ChevronLeft className="h-4 w-4" />Previous</span>}
        <span className="num">Page {page} of {pageCount}</span>
        {page < pageCount ? <Link className={btn} href={href(page + 1)}>Next<ChevronRight className="h-4 w-4" /></Link> : <span className={cn(btn, "opacity-50")}>Next<ChevronRight className="h-4 w-4" /></span>}
      </div>
    </nav>
  );
}
