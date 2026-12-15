"use client";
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

export function FilterSelect({ name, label, options }: { name: string; label: string; options: { value: string; label: string }[] }) {
  const { sp, set } = useSetParam();
  return (
    <Select aria-label={label} value={sp.get(name) ?? ""} onChange={(e) => set({ [name]: e.target.value || undefined })} className="w-full sm:w-44">
      <option value="">{label}: All</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </Select>
  );
}

/** Date range bound to ?from=&to= (native date inputs use YYYY-MM-DD; display stays DD-MM-YYYY elsewhere). */
export function DateRange() {
  const { sp, set } = useSetParam();
  return (
    <div className="flex items-center gap-2">
      <Input type="date" aria-label="From date" value={sp.get("from") ?? ""} onChange={(e) => set({ from: e.target.value || undefined })} className="w-40" />
      <span className="text-zinc-400">–</span>
      <Input type="date" aria-label="To date" value={sp.get("to") ?? ""} onChange={(e) => set({ to: e.target.value || undefined })} className="w-40" />
    </div>
  );
}
