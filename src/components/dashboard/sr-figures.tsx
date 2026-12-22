import Link from "next/link";
import type { TargetProgress } from "@/lib/target-calc";

/** SR & DSR figures of the current month: all of them for the office (OD-34), one's own for a self-service login (M4). */
export function SrFigures({ title, icon, money, fieldCash, commissionPayable, pending, targets: t, own = false }: {
  title: string; icon?: React.ReactNode; money: (v: string) => string; fieldCash: string; commissionPayable: string;
  pending?: { count: number; amount: string }; targets: TargetProgress; own?: boolean;
}) {
  const none = t.withTarget === 0;
  const target = (label: string, x: TargetProgress["sales"]) => ({
    label, value: none ? "No target set" : x.percent === null ? "—" : `${x.percent} %`, sub: none ? undefined : `${money(x.achieved)} of ${money(x.target)}`,
  });
  const cells: { label: string; value: string; sub?: string }[] = [
    { label: "Field cash not yet deposited", value: money(fieldCash) },
    ...(pending ? [{ label: "Field collections waiting to be posted", value: money(pending.amount), sub: `${pending.count} entr${pending.count === 1 ? "y" : "ies"}` }] : []),
    { label: "Commission payable", value: money(commissionPayable) },
    target("Sales target achieved", t.sales),
    target("Collection target achieved", t.collections),
  ];
  const link = "text-brand-700 underline";
  return (
    <section aria-label={title} className="mt-4 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm">
      <header className="flex items-center gap-2 bg-brand-700 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-white">{icon}{title}</header>
      <dl className={`grid gap-px bg-zinc-100 sm:grid-cols-2 ${cells.length === 5 ? "xl:grid-cols-5" : "xl:grid-cols-4"}`}>
        {cells.map((c) => (
          <div key={c.label} className="bg-white px-4 py-3">
            <dt className="text-xs text-zinc-600">{c.label}</dt>
            <dd className="num mt-1 text-lg font-semibold text-zinc-900">{c.value}{c.sub && <span className="block text-[11px] font-normal text-zinc-500">{c.sub}</span>}</dd>
          </div>
        ))}
      </dl>
      <p className="border-t border-zinc-100 px-4 py-2 text-[11px] text-zinc-500">
        {!own && !none && `Targets: ${t.withTarget} SR / DSR(s) with a target${t.withoutTarget ? `; ${t.withoutTarget} without one not counted` : ""} · `}
        <Link className={link} href="/sr/targets">Targets</Link> · <Link className={link} href="/sr/field-collections">Field collections</Link> · <Link className={link} href="/sr/commission">Commission</Link>
      </p>
    </section>
  );
}
