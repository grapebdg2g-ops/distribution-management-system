import { cn } from "@/lib/cn";

export function SummaryCard({ title, icon, rows, accent = "brand" }: {
  title: string; icon: React.ReactNode; accent?: "brand" | "emerald" | "sky" | "amber";
  rows: { label: string; value: string; sub?: string; strong?: boolean }[];
}) {
  const bar = { brand: "bg-brand-700", emerald: "bg-emerald-600", sky: "bg-sky-600", amber: "bg-amber-600" }[accent];
  return (
    <section className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm">
      <header className={cn("flex items-center gap-2 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white", bar)}>
        {icon}{title}
      </header>
      <dl className="divide-y divide-zinc-100">
        {rows.map((r) => (
          <div key={r.label} className="flex items-baseline justify-between gap-3 px-4 py-2.5">
            <dt className="text-sm text-zinc-600">{r.label}</dt>
            <dd className="text-right">
              <span className={cn("num text-sm text-zinc-900", r.strong ? "font-bold" : "font-semibold")}>{r.value}</span>
              {r.sub && <span className="num block text-[11px] text-zinc-500">{r.sub}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-8 text-center text-sm text-zinc-500">{children}</p>;
}
