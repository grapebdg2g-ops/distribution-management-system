"use client";
import { DateInput } from "@/components/ui/date-input";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { todayISO } from "@/lib/dates";
import { formatNumber } from "@/lib/money";
import { ADJUSTMENT_REASONS, OUT_ONLY_REASONS, type AdjustmentReasonKey } from "@/lib/validation/stock";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { ProductPicker } from "@/components/forms/product-picker";
import { useSubmit } from "@/components/forms/use-submit";

export type AdjLine = { productId: string; code: string; name: string; unit: string; stock: string; avgCost: string; direction: "IN" | "OUT"; qty: string; unitCost: string; note: string };
export type AdjValues = { date: string; reason: AdjustmentReasonKey; note: string; items: AdjLine[] };

export function AdjustmentForm({ id, initial }: { id?: string; initial?: AdjValues }) {
  const router = useRouter();
  const [v, setV] = useState<AdjValues>(initial ?? { date: todayISO(), reason: "DAMAGE", note: "", items: [] });
  const s = useSubmit();
  const outOnly = OUT_ONLY_REASONS.includes(v.reason);
  const setItem = (i: number, patch: Partial<AdjLine>) => setV({ ...v, items: v.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  const err = (k: string) => s.fieldErrors[k];
  return (
    <form noValidate className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      const body = { date: v.date, reason: v.reason, note: v.note, items: v.items.map((i) => ({ productId: i.productId, qty: i.direction === "OUT" ? `-${i.qty.replace(/^-/, "")}` : i.qty.replace(/^-/, ""), unitCost: i.direction === "IN" ? i.unitCost : null, note: i.note })) };
      void s.run(
        () => (id ? api<{ id: string }>(`/api/v1/stock-adjustments/${id}`, { method: "PATCH", body }) : api<{ id: string }>("/api/v1/stock-adjustments", { body, idempotent: true })),
        (r) => router.push(`/stock/adjustments/${r?.id ?? id}`),
      );
    }}>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-3">
          <Field label="Reason" htmlFor="af-reason" error={err("reason")} required>
            <Select id="af-reason" value={v.reason} onChange={(e) => { const r = e.target.value as AdjustmentReasonKey; setV({ ...v, reason: r, items: OUT_ONLY_REASONS.includes(r) ? v.items.map((i) => ({ ...i, direction: "OUT" })) : v.items }); }}>
              {Object.entries(ADJUSTMENT_REASONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          <Field label="Date" htmlFor="af-date" error={err("date")} required><DateInput id="af-date" max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
          <Field label="Note" htmlFor="af-note" error={err("note")}><Input id="af-note" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Products" />
        <div className="border-b border-zinc-100 p-3">
          <ProductPicker exclude={v.items.map((i) => i.productId)} onPick={(p) => setV({ ...v, items: [...v.items, { productId: p.id, code: p.code, name: p.name, unit: p.unit.shortName, stock: p.stock, avgCost: p.avgCost, direction: "OUT", qty: "1", unitCost: Number(p.avgCost) > 0 ? p.avgCost : p.purchasePrice, note: "" }] })} />
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500"><tr><th className="px-3 py-2 text-left">Product</th><th className="px-3 py-2 text-left">Change</th><th className="px-3 py-2 text-right">Qty</th><th className="px-3 py-2 text-right">Unit cost (৳)</th><th className="px-3 py-2 text-left">Line note</th><th className="px-3 py-2"><span className="sr-only">Remove</span></th></tr></thead>
            <tbody className="divide-y divide-zinc-100">
              {v.items.length === 0 && <tr><td colSpan={6} className="px-3 py-6 text-center text-zinc-500">Search above to add products.</td></tr>}
              {v.items.map((it, i) => (
                <tr key={it.productId}>
                  <td className="px-3 py-2"><div className="font-medium">{it.name}</div><div className="text-xs text-zinc-500">{it.code} · in stock {formatNumber(it.stock, 3)} {it.unit} · avg {formatNumber(it.avgCost, 4)}</div>{err(`items.${i}.productId`) && <p className="text-xs text-red-600">{err(`items.${i}.productId`)}</p>}</td>
                  <td className="px-3 py-2">
                    <Select aria-label={`Direction for ${it.name}`} value={it.direction} disabled={outOnly} onChange={(e) => setItem(i, { direction: e.target.value as "IN" | "OUT" })} className="w-32">
                      <option value="OUT">Remove</option><option value="IN">Add</option>
                    </Select>
                  </td>
                  <td className="px-3 py-2"><Input aria-label={`Quantity of ${it.name}`} className="ml-auto w-24 text-right" inputMode="decimal" value={it.qty} onChange={(e) => setItem(i, { qty: e.target.value })} />{err(`items.${i}.qty`) && <p className="text-right text-xs text-red-600">{err(`items.${i}.qty`)}</p>}</td>
                  <td className="px-3 py-2 text-right">{it.direction === "IN"
                    ? <><Input aria-label={`Unit cost of ${it.name}`} className="ml-auto w-28 text-right" inputMode="decimal" value={it.unitCost} onChange={(e) => setItem(i, { unitCost: e.target.value })} />{err(`items.${i}.unitCost`) && <p className="text-xs text-red-600">{err(`items.${i}.unitCost`)}</p>}</>
                    : <span className="text-xs text-zinc-500">At average cost</span>}</td>
                  <td className="px-3 py-2"><Input aria-label={`Note for ${it.name}`} value={it.note} onChange={(e) => setItem(i, { note: e.target.value })} /></td>
                  <td className="px-3 py-2 text-right"><Button type="button" variant="ghost" size="sm" aria-label={`Remove ${it.name}`} onClick={() => setV({ ...v, items: v.items.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <p className="text-xs text-zinc-500">An adjustment is a draft until you submit it and another user with approval rights approves it; approval posts the stock change and the accounting entry.</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => router.back()}>Cancel</Button>
        <Button type="submit" loading={s.busy} disabled={!v.items.length}>Save draft</Button>
      </div>
    </form>
  );
}
