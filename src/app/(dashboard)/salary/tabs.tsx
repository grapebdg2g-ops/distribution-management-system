import Link from "next/link";
import { cn } from "@/lib/cn";

/** Sheets · Payments · Reports · Structures · Approvals (Phase 5 Steps 6c–6e). */
export function SalaryTabs({ active }: { active: "sheets" | "payments" | "reports" | "structures" | "approvals" }) {
  const tabs = [
    { key: "sheets", label: "Salary sheets", href: "/salary" },
    { key: "payments", label: "Payments", href: "/salary/payments" },
    { key: "reports", label: "Reports", href: "/salary/reports" },
    { key: "structures", label: "Structures", href: "/salary/structures" },
    { key: "approvals", label: "Approvals", href: "/salary/approvals" },
  ];
  return (
    <nav className="mb-4 flex gap-1 border-b border-zinc-200 print:hidden">
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} className={cn("-mb-px border-b-2 px-4 py-2 text-sm font-medium", active === t.key ? "border-brand-600 text-brand-700" : "border-transparent text-zinc-500 hover:text-zinc-800")}>{t.label}</Link>
      ))}
    </nav>
  );
}

export function SheetStatusBadge({ status }: { status: string }) {
  const tone = status === "POSTED" ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
    : status === "SUBMITTED" ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200"
    : status === "REVERSED" ? "bg-zinc-100 text-zinc-600"
    : "bg-brand-100 text-brand-800";
  return <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", tone)}>{status.toLowerCase()}</span>;
}

export function PaymentStatusBadge({ status }: { status: "PAID" | "REVERSED" | "REVERSAL_PENDING" | string }) {
  const tone = status === "PAID" ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
    : status === "REVERSAL_PENDING" ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200"
    : "bg-zinc-100 text-zinc-600";
  const label = status === "REVERSAL_PENDING" ? "reversal pending" : status.toLowerCase();
  return <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", tone)}>{label}</span>;
}
