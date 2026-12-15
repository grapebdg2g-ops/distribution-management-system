"use client";
import { DateInput } from "@/components/ui/date-input";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { calcPurchase, type AllocationBasis } from "@/lib/purchase-calc";
import { formatBDT, formatNumber } from "@/lib/money";
import { todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { ProductPicker } from "@/components/forms/product-picker";
import { useSubmit } from "@/components/forms/use-submit";

type Opt = { id: string; name: string };
export type PurchaseLine = { productId: string; code: string; name: string; unit: string; allowDecimal: boolean; stock: string; qty: string; rate: string; discount: string };
export type PurchaseCostLine = { description: string; amount: string; paidFromAccountId: string };
export type PurchaseFormValues = { date: string; supplierId: string; supplierInvoiceNo: string; note: string; discount: string; items: PurchaseLine[]; costs: PurchaseCostLine[] };

const num = (s: string) => /^\d+(\.\d+)?$/.test(s.trim().replace(/,/g, ""));

export function PurchaseForm({ id, initial, suppliers, accounts, basis }: {
  id?: string; initial?: PurchaseFormValues; suppliers: Opt[]; accounts: Opt[]; basis: AllocationBasis;
}) {
  const router = useRouter();
  const [v, setV] = useState<PurchaseFormValues>(initial ?? { date: todayISO(), supplierId: "", supplierInvoiceNo: "", note: "", discount: "0", items: [], costs: [] });
  const s = useSubmit();

  const calc = useMemo(() => {
    const items = v.items.map((i) => ({ qty: num(i.qty) ? i.qty : "0", rate: num(i.rate) ? i.rate : "0", discount: num(i.discount) ? i.discount : "0" }));
    const costs = v.costs.map((c) => ({ amount: num(c.amount) ? c.amount : "0", paidFromAccountId: c.paidFromAccountId || null }));
    try { return calcPurchase(items, num(v.discount) ? v.discount : "0", costs, basis); } catch { return null; }
  }, [v, basis]);

  const setItem = (i: number, patch: Partial<PurchaseLine>) => setV({ ...v, items: v.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  const setCost = (i: number, patch: Partial<PurchaseCostLine>) => setV({ ...v, costs: v.costs.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const err = (k: string) => s.fieldErrors[k];

  const save = () => s.run(async () => {
    const body = {
      date: v.date, supplierId: v.supplierId, supplierInvoiceNo: v.supplierInvoiceNo, note: v.note, discount: v.discount || "0",
      items: v.items.map((i) => ({ productId: i.productId, qty: i.qty, rate: i.rate, discount: i.discount || "0" })),
      costs: v.costs.map((c) => ({ description: c.description, amount: c.amount, paidFromAccountId: c.paidFromAccountId || null })),
    };
    return id
      ? api<{ id: string }>(`/api/v1/purchases/${id}`, { method: "PATCH", body })
      : api<{ id: string }>("/api/v1/purchases", { body, idempotent: true });
  }, (r) => router.push(`/purchases/${r?.id ?? id}`));

  return (
    <form noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-4">
          <Field label="Supplier" htmlFor="pf-sup" error={err("supplierId")} required className="sm:col-span-2">
            <Select id="pf-sup" value={v.supplierId} onChange={(e) => setV({ ...v, supplierId: e.target.value })}>
              <option value="">Select supplier</option>
              {suppliers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </Field>
          <Field label="Date" htmlFor="pf-date" error={err("date")} required hint="Not earlier than the latest stock movement of these products">
            <DateInput id="pf-date" max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} />
          </Field>
          <Field label="Supplier invoice no." htmlFor="pf-inv" error={err("supplierInvoiceNo")}><Input id="pf-inv" value={v.supplierInvoiceNo} onChange={(e) => setV({ ...v, supplierInvoiceNo: e.target.value })} /></Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Products" />
        <div className="border-b border-zinc-100 p-3">
          <ProductPicker exclude={v.items.map((i) => i.productId)} onPick={(p) => setV({ ...v, items: [...v.items, { productId: p.id, code: p.code, name: p.name, unit: p.unit.shortName, allowDecimal: p.unit.allowDecimal, stock: p.stock, qty: "1", rate: p.purchasePrice, discount: "0" }] })} />
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500">
              <tr><th className="px-3 py-2 text-left">Product</th><th className="px-3 py-2 text-right">Qty</th><th className="px-3 py-2 text-right">Rate (৳)</th><th className="px-3 py-2 text-right">Discount (৳)</th><th className="px-3 py-2 text-right">Line total</th><th className="px-3 py-2 text-right">Landed unit cost</th><th className="px-3 py-2"><span className="sr-only">Remove</span></th></tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {v.items.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-zinc-500">Search above to add products.</td></tr>}
              {v.items.map((it, i) => (
                <tr key={it.productId}>
                  <td className="px-3 py-2"><div className="font-medium text-zinc-900">{it.name}</div><div className="text-xs text-zinc-500">{it.code} · in stock {formatNumber(it.stock, it.allowDecimal ? 3 : 0)} {it.unit}</div></td>
                  <td className="px-3 py-2"><div className="flex items-center justify-end gap-1"><Input aria-label={`Quantity of ${it.name}`} className="w-24 text-right" inputMode="decimal" value={it.qty} onChange={(e) => setItem(i, { qty: e.target.value })} /><span className="w-8 text-xs text-zinc-500">{it.unit}</span></div></td>
                  <td className="px-3 py-2"><Input aria-label={`Rate of ${it.name}`} className="ml-auto w-28 text-right" inputMode="decimal" value={it.rate} onChange={(e) => setItem(i, { rate: e.target.value })} /></td>
                  <td className="px-3 py-2"><Input aria-label={`Discount on ${it.name}`} className="ml-auto w-24 text-right" inputMode="decimal" value={it.discount} onChange={(e) => setItem(i, { discount: e.target.value })} /></td>
                  <td className="px-3 py-2 text-right">{calc ? formatBDT(calc.lines[i]?.lineTotal ?? 0, { symbol: false }) : "—"}</td>
                  <td className="px-3 py-2 text-right text-zinc-600">{calc && calc.lines[i] ? formatNumber(calc.lines[i].landedUnitCost, 4) : "—"}</td>
                  <td className="px-3 py-2 text-right"><Button type="button" variant="ghost" size="sm" aria-label={`Remove ${it.name}`} onClick={() => setV({ ...v, items: v.items.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Extra costs (landed cost)" action={<Button type="button" variant="outline" size="sm" onClick={() => setV({ ...v, costs: [...v.costs, { description: "", amount: "", paidFromAccountId: "" }] })}><Plus className="h-4 w-4" />Add cost</Button>} />
          <CardBody className="space-y-3">
            <p className="text-xs text-zinc-500">Transport, labour and similar costs are added to the stock value, shared {basis === "BY_QUANTITY" ? "by quantity" : "by line value"}. “Billed by supplier” adds the cost to the supplier’s bill; otherwise choose the account you paid it from.</p>
            {v.costs.length === 0 && <p className="text-sm text-zinc-500">No extra costs.</p>}
            {v.costs.map((c, i) => (
              <div key={i} className="grid items-end gap-2 sm:grid-cols-[1fr_8rem_12rem_auto]">
                <Field label="Description" htmlFor={`pc-d-${i}`} error={err(`costs.${i}.description`)}><Input id={`pc-d-${i}`} value={c.description} onChange={(e) => setCost(i, { description: e.target.value })} placeholder="Transport" /></Field>
                <Field label="Amount (৳)" htmlFor={`pc-a-${i}`} error={err(`costs.${i}.amount`)}><Input id={`pc-a-${i}`} inputMode="decimal" className="text-right" value={c.amount} onChange={(e) => setCost(i, { amount: e.target.value })} /></Field>
                <Field label="Paid by" htmlFor={`pc-p-${i}`}>
                  <Select id={`pc-p-${i}`} value={c.paidFromAccountId} onChange={(e) => setCost(i, { paidFromAccountId: e.target.value })}>
                    <option value="">Billed by supplier</option>
                    {accounts.map((a) => <option key={a.id} value={a.id}>Paid from {a.name}</option>)}
                  </Select>
                </Field>
                <Button type="button" variant="ghost" size="sm" aria-label="Remove cost" onClick={() => setV({ ...v, costs: v.costs.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
              </div>
            ))}
            <Field label="Note" htmlFor="pf-note" error={err("note")}><Textarea id="pf-note" rows={2} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Totals" />
          <CardBody className="space-y-2 text-sm">
            <Row label="Subtotal" value={calc?.subtotal} />
            <div className="flex items-center justify-between gap-2"><label htmlFor="pf-disc" className="text-zinc-600">Invoice discount</label><Input id="pf-disc" inputMode="decimal" className="w-28 text-right" value={v.discount} onChange={(e) => setV({ ...v, discount: e.target.value })} /></div>
            <Row label="Extra costs billed by supplier" value={calc?.supplierCosts} />
            <Row label="Payable to supplier" value={calc?.grandTotal} strong />
            <hr className="border-zinc-100" />
            <Row label="Extra costs paid directly" value={calc?.directCosts} />
            <Row label="Stock value received" value={calc?.inventoryValue} />
            {calc?.errors.map((e) => <Alert key={e} tone="warning">{e}</Alert>)}
          </CardBody>
        </Card>
      </div>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => router.back()}>Cancel</Button>
        <Button type="submit" loading={s.busy} disabled={!v.items.length}>{id ? "Save draft" : "Save as draft"}</Button>
      </div>
    </form>
  );
}

function Row({ label, value, strong }: { label: string; value?: { toString(): string }; strong?: boolean }) {
  return <div className={`flex justify-between ${strong ? "text-base font-semibold text-zinc-900" : "text-zinc-600"}`}><span>{label}</span><span>{value !== undefined ? formatBDT(value.toString()) : "—"}</span></div>;
}
