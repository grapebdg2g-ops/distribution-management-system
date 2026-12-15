"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Search } from "lucide-react";
import { api } from "@/lib/api-client";
import { Input } from "@/components/ui/form";

export type ProductOption = {
  id: string; code: string; name: string; purchasePrice: string; stock: string; avgCost: string;
  unit: { shortName: string; allowDecimal: boolean };
};

/** Search-as-you-type product chooser (name, code, SKU or scanned barcode). */
export function ProductPicker({ onPick, exclude = [], placeholder = "Add product: type name, code or scan barcode", autoFocus }: {
  onPick: (p: ProductOption) => void; exclude?: string[]; placeholder?: string; autoFocus?: boolean;
}) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<ProductOption[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(async () => {
      setLoading(true);
      try { setItems(await api<ProductOption[]>(`/api/v1/products/options?search=${encodeURIComponent(q)}`)); setActive(0); }
      catch { setItems([]); }
      finally { setLoading(false); }
    }, 200);
    return () => clearTimeout(t);
  }, [q, open]);

  useEffect(() => {
    const h = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  const shown = items.filter((i) => !exclude.includes(i.id));
  const pick = (p: ProductOption) => { onPick(p); setQ(""); setOpen(false); };

  return (
    <div className="relative" ref={box}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden />
      <Input
        role="combobox" aria-expanded={open} aria-controls={listId} aria-label="Add product" autoFocus={autoFocus}
        className="pl-9" placeholder={placeholder} value={q}
        onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, shown.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === "Enter") { e.preventDefault(); if (shown[active]) pick(shown[active]); }
          if (e.key === "Escape") setOpen(false);
        }}
      />
      {open && (
        <ul id={listId} role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-zinc-200 bg-white py-1 shadow-lg">
          {loading && shown.length === 0 && <li className="px-3 py-2 text-sm text-zinc-500">Searching…</li>}
          {!loading && shown.length === 0 && <li className="px-3 py-2 text-sm text-zinc-500">No active products found</li>}
          {shown.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === active}
              className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm ${i === active ? "bg-brand-50" : ""}`}
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(p); }}>
              <span><span className="font-medium text-zinc-900">{p.name}</span> <span className="text-xs text-zinc-500">{p.code}</span></span>
              <span className="text-xs text-zinc-500">Stock {Number(p.stock).toLocaleString("en-US", { maximumFractionDigits: 3 })} {p.unit.shortName}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
