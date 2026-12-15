import Link from "next/link";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { cn } from "@/lib/cn";

export function Table({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("overflow-x-auto", className)}>
      <table className="min-w-full divide-y divide-zinc-200 text-sm">{children}</table>
    </div>
  );
}
export const THead = ({ children }: { children: React.ReactNode }) => <thead className="bg-zinc-50">{children}</thead>;
export const TBody = ({ children }: { children: React.ReactNode }) => <tbody className="divide-y divide-zinc-100 bg-white">{children}</tbody>;
export function Th({ children, className, align = "left" }: { children?: React.ReactNode; className?: string; align?: "left" | "right" | "center" }) {
  return <th scope="col" className={cn("whitespace-nowrap px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-zinc-500", `text-${align}`, className)}>{children}</th>;
}
export function Td({ children, className, align = "left", colSpan }: { children?: React.ReactNode; className?: string; align?: "left" | "right" | "center"; colSpan?: number }) {
  return <td colSpan={colSpan} className={cn("px-4 py-2.5 text-zinc-700", `text-${align}`, align === "right" && "num", className)}>{children}</td>;
}

/** Column header that toggles ?sort=&dir= in the URL (server-side sorting). */
export function SortTh({ label, field, params, basePath, align }: {
  label: string; field: string; params: Record<string, string | undefined>; basePath: string; align?: "left" | "right";
}) {
  const active = params.sort === field;
  const dir = active && params.dir === "asc" ? "desc" : "asc";
  const qs = new URLSearchParams(Object.entries({ ...params, sort: field, dir, page: "1" }).filter(([, v]) => v) as [string, string][]);
  const Icon = !active ? ArrowUpDown : params.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <Th align={align}>
      <Link href={`${basePath}?${qs}`} className="inline-flex items-center gap-1 hover:text-zinc-800" aria-sort={active ? (params.dir === "asc" ? "ascending" : "descending") : undefined}>
        {label}<Icon className="h-3 w-3" aria-hidden />
      </Link>
    </Th>
  );
}

export function EmptyRow({ colSpan, children }: { colSpan: number; children: React.ReactNode }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-4 py-10 text-center text-sm text-zinc-500">{children}</td>
    </tr>
  );
}
