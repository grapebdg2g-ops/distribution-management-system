import Link from "next/link";
import { cn } from "@/lib/cn";

/** Statements · Payments · Rules. Rules are hidden from SR / DSR self-service accounts (rates of other reps). */
export function CommissionTabs({ active, showRules }: { active: "statements" | "payments" | "rules"; showRules: boolean }) {
  const tabs = [
    { key: "statements", label: "Statements", href: "/sr/commission" },
    { key: "payments", label: "Payments", href: "/sr/commission/payments" },
    ...(showRules ? [{ key: "rules", label: "Rules", href: "/sr/commission/rules" }] : []),
  ];
  return (
    <nav className="mb-4 flex gap-1 border-b border-zinc-200 print:hidden">
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} className={cn("-mb-px border-b-2 px-4 py-2 text-sm font-medium", active === t.key ? "border-brand-600 text-brand-700" : "border-transparent text-zinc-500 hover:text-zinc-800")}>{t.label}</Link>
      ))}
    </nav>
  );
}
