"use client";
import { DateInput } from "@/components/ui/date-input";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Search } from "lucide-react";
import { Input, Select } from "./form";

function useSetParam() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [pending, start] = useTransition();
  const set = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    next.set("page", "1");
    start(() => router.replace(`${pathname}?${next}`));
  };
  return { sp, set, pending };
}

/** Debounced search box bound to ?search= */
export function SearchBox({ placeholder = "Search…" }: { placeholder?: string }) {
  const { sp, set } = useSetParam();
  const [v, setV] = useState(sp.get("search") ?? "");
  useEffect(() => {
    const t = setTimeout(() => {
      if ((sp.get("search") ?? "") !== v) set({ search: v || undefined });
    }, 350);
    return () => clearTimeout(t);
  }, [v]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="relative w-full sm:w-64">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden />
      <Input aria-label="Search" placeholder={placeholder} value={v} onChange={(e) => setV(e.target.value)} className="pl-9" />
    </div>
  );
}

export function FilterSelect({ name, label, options, none }: { name: string; label: string; options: { value: string; label: string }[]; none?: string }) {
  const { sp, set } = useSetParam();
  return (
    <Select aria-label={label} value={sp.get(name) ?? ""} onChange={(e) => set({ [name]: e.target.value || undefined })} className="w-full sm:w-44">
      <option value="">{none ?? `${label}: All`}</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </Select>
  );
}

/** Date range bound to ?from=&to= (shown as DD-MM-YYYY, kept in the URL as YYYY-MM-DD). */
export function DateRange() {
  const { sp, set } = useSetParam();
  return (
    <div className="flex items-center gap-2">
      <DateInput aria-label="From date" value={sp.get("from") ?? ""} onChange={(d) => set({ from: d || undefined })} className="w-40" />
      <span className="text-zinc-400">–</span>
      <DateInput aria-label="To date" value={sp.get("to") ?? ""} onChange={(d) => set({ to: d || undefined })} className="w-40" />
    </div>
  );
}

/** Single "as at" date bound to ?asOf= (statements such as the trial balance and balance sheet). */
export function AsOfDate({ label = "As at" }: { label?: string }) {
  const { sp, set } = useSetParam();
  return (
    <label className="flex items-center gap-2 text-sm text-zinc-600">
      {label}
      <DateInput aria-label={label} value={sp.get("asOf") ?? ""} onChange={(d) => set({ asOf: d || undefined })} className="w-40" />
    </label>
  );
}
