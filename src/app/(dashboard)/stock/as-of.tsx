"use client";
import { DateInput } from "@/components/ui/date-input";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { todayISO } from "@/lib/dates";

/** ?asOf=YYYY-MM-DD: value stock as it stood at the end of that day. */
export function AsOfDate() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [, start] = useTransition();
  return (
    <label className="flex items-center gap-2 whitespace-nowrap text-sm text-zinc-600">
      As of
      <DateInput aria-label="Value stock as of date" max={todayISO()} className="w-40" value={sp.get("asOf") ?? ""} onChange={(d) => { const n = new URLSearchParams(sp.toString()); if (d) n.set("asOf", d); else n.delete("asOf"); n.set("page", "1"); start(() => router.replace(`${pathname}?${n}`)); }} />
    </label>
  );
}
