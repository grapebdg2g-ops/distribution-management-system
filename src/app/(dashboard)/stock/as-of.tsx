"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { Input } from "@/components/ui/form";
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
      <Input type="date" aria-label="Value stock as of date" max={todayISO()} className="w-40" value={sp.get("asOf") ?? ""}
        onChange={(e) => { const n = new URLSearchParams(sp.toString()); if (e.target.value) n.set("asOf", e.target.value); else n.delete("asOf"); n.set("page", "1"); start(() => router.replace(`${pathname}?${n}`)); }} />
    </label>
  );
}
