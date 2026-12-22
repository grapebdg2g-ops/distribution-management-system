import Link from "next/link";
import { cn } from "@/lib/cn";
import { Badge } from "@/components/ui/badge";

/** Delivery log · Due reminders · Templates (Phase 5 Step 7). Reminders show only to users who can queue them. */
export function MessagingTabs({ active, canRemind }: { active: "log" | "reminders" | "templates"; canRemind: boolean }) {
  const tabs = [
    { key: "log", label: "Delivery log", href: "/messaging" },
    ...(canRemind ? [{ key: "reminders", label: "Due reminders", href: "/messaging/reminders" }] : []),
    { key: "templates", label: "Templates", href: "/messaging/templates" },
  ];
  return (
    <nav className="mb-4 flex gap-1 border-b border-zinc-200 print:hidden" aria-label="Messaging">
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} aria-current={active === t.key ? "page" : undefined} className={cn("-mb-px border-b-2 px-4 py-2 text-sm font-medium", active === t.key ? "border-brand-600 text-brand-700" : "border-transparent text-zinc-500 hover:text-zinc-800")}>{t.label}</Link>
      ))}
    </nav>
  );
}

/** Message state; a log-only SMS is never shown as sent (OD-20). */
export function MessageStatusBadge({ status, label }: { status: string; label: string }) {
  const tone = status === "FAILED" ? "red" : status === "SENT" ? (label === "Sent" ? "green" : "blue") : status === "SENDING" ? "brand" : "amber";
  return <Badge tone={tone} className="rounded-lg">{label}</Badge>;
}
