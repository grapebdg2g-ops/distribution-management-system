"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Lock, Search, Trash2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { calcSale } from "@/lib/sales-calc";
import { formatBDT, formatNumber } from "@/lib/money";
import { todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { DateInput } from "@/components/ui/date-input";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

export type CustomerOpt = { id: string; code: string; name: string; businessName?: string | null; type: string; defaultTier: string; isWalkIn: boolean; creditLimit: string; mobile: string };
export type RepOpt = { id: string; code: string; name: string; type: string };
export type SaleLine = {
  productId: string; code: string; name: string; unit: string; allowDecimal: boolean; stock: string; vatRate: string;
  qty: string; listRate: string; rate: string; discount: string;
  /** Open-order quantity of this product (orders screen, information only: decision Q3). */
  pending?: string;
  /** Invoice from an order: the most that can still be invoiced on this line. */
  maxQty?: string;
};
export type SaleFormValues = {
  date: string; customer: CustomerOpt | null; channel: "WHOLESALE" | "RETAIL"; salesRepId: string; note: string;
  invoiceDiscount: string; deliveryCharge: string; roundOff: string; items: SaleLine[];
  /** Orders only. */
  deliveryDate?: string;
  /** Invoice made from a sales order: customer and products are fixed by the order. */
  order?: { id: string; orderNo: string } | null;
};
export type SaleFormSettings = { vatEnabled: boolean; maxItemDiscountPercent: string; maxInvoiceDiscountPercent: string; roundOffLimit: string; canChangeRate: boolean };

type ProductOpt = { id: string; code: string; name: string; unit: { shortName: string; allowDecimal: boolean }; stock: string; pending: string; price: string; vatRate: string };

const num = (s: string) => /^\d+(\.\d+)?$/.test(s.trim().replace(/,/g, ""));
const signed = (s: string) => /^-?\d+(\.\d+)?$/.test(s.trim());

/**
 * Invoice entry. Prices come from the server (special price → wholesale/retail). The rate is
 * read-only unless the user may change rates (decision Q1); discounts are open to every invoice
 * creator (decision Q8). The server repeats every check; this screen only previews the totals.
 */
export function SaleForm({ id, initial, reps, settings, mode = "invoice" }: { id?: string; initial: SaleFormValues; reps: RepOpt[]; settings: SaleFormSettings; mode?: "invoice" | "order" }) {
  const router = useRouter();
  const [v, setV] = useState<SaleFormValues>(initial);
  const s = useSubmit();
  const walkIn = !!v.customer?.isWalkIn;
  const isOrder = mode === "order";
  const fromOrder = !isOrder && !!v.order;

  const calc = useMemo(() => {
    const items = v.items.map((i) => ({ qty: num(i.qty) ? i.qty : "0", rate: num(i.rate) ? i.rate : "0", discount: num(i.discount) ? i.discount : "0", vatRate: i.vatRate }));
    try {
      return calcSale(items, {
        invoiceDiscount: num(v.invoiceDiscount) ? v.invoiceDiscount : "0", deliveryCharge: num(v.deliveryCharge) ? v.deliveryCharge : "0",
        roundOff: signed(v.roundOff) ? v.roundOff : "0", vatEnabled: settings.vatEnabled, maxItemDiscountPercent: settings.maxItemDiscountPercent,
        maxInvoiceDiscountPercent: settings.maxInvoiceDiscountPercent, roundOffLimit: settings.roundOffLimit,
      });
    } catch { return null; }
  }, [v, settings]);

  /** Re-price lines that still carry the list price when the customer, channel or date changes. */
  const reprice = async (next: SaleFormValues) => {
    setV(next);
    if (!next.customer || !next.items.length) return;
    try {
      const qs = new URLSearchParams({ customerId: next.customer.id, channel: next.channel, date: next.date });
      qs.set("ids", next.items.map((i) => i.productId).join(","));
      const found = new Map((await api<ProductOpt[]>(`/api/v1/sales/products?${qs}`)).map((p) => [p.id, p]));
      setV((cur) => ({ ...cur, items: cur.items.map((i) => {
        const p = found.get(i.productId);
        if (!p) return i;
        const kept = i.rate !== i.listRate;
        return { ...i, listRate: p.price, rate: kept ? i.rate : p.price, stock: p.stock, pending: p.pending };
      }) }));
    } catch { /* the server re-prices at save anyway */ }
  };

  const setItem = (i: number, patch: Partial<SaleLine>) => setV({ ...v, items: v.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  const err = (k: string) => s.fieldErrors[k];

  const save = () => s.run(async () => {
    if (isOrder) {
      const body = {
        date: v.date, customerId: v.customer?.id ?? "", channel: v.channel, salesRepId: v.salesRepId || null, note: v.note, deliveryDate: v.deliveryDate || null,
        items: v.items.map((i) => ({ productId: i.productId, qty: i.qty, rate: i.rate === i.listRate ? null : i.rate, discount: i.discount || "0" })),
      };
      return id
        ? api<{ id: string }>(`/api/v1/orders/${id}`, { method: "PATCH", body })
        : api<{ id: string }>("/api/v1/orders", { body, idempotent: true });
    }
    const body = {
      orderId: v.order?.id ?? null,
      date: v.date, customerId: v.customer?.id ?? "", channel: v.channel, salesRepId: v.salesRepId || null, note: v.note,
      invoiceDiscount: v.invoiceDiscount || "0", deliveryCharge: v.deliveryCharge || "0", roundOff: v.roundOff || "0",
      items: v.items.map((i) => ({ productId: i.productId, qty: i.qty, rate: i.rate === i.listRate ? null : i.rate, discount: i.discount || "0" })),
    };
    return id
      ? api<{ id: string }>(`/api/v1/sales/${id}`, { method: "PATCH", body })
      : api<{ id: string }>("/api/v1/sales", { body, idempotent: true });
  }, (r) => router.push(`${isOrder ? "/orders" : "/sales"}/${r?.id ?? id}`));

  return (
    <form noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-4">
          <Field label="Customer" htmlFor="sf-cust" error={err("customerId")} required className="sm:col-span-2">
            {fromOrder
              ? <Input id="sf-cust" readOnly value={v.customer ? `${v.customer.name} (${v.customer.code})` : ""} />
              : <CustomerPicker id="sf-cust" value={v.customer} onPick={(c) => void reprice({ ...v, customer: c, channel: c.isWalkIn ? "RETAIL" : (c.defaultTier as "WHOLESALE" | "RETAIL") })} />}
          </Field>
          <Field label={isOrder ? "Order date" : "Date"} htmlFor="sf-date" error={err("date")} required hint={isOrder ? undefined : "Not earlier than the latest stock movement of these products"}>
            <DateInput id="sf-date" max={todayISO()} value={v.date} onChange={(d) => void reprice({ ...v, date: d })} />
          </Field>
          <Field label="Price list" htmlFor="sf-chan" error={err("channel")} hint={walkIn ? "Walk-in sales use retail prices" : undefined}>
            <Select id="sf-chan" value={v.channel} disabled={walkIn || fromOrder} onChange={(e) => void reprice({ ...v, channel: e.target.value as "WHOLESALE" | "RETAIL" })}>
              <option value="WHOLESALE">Wholesale</option>
              <option value="RETAIL">Retail</option>
            </Select>
          </Field>
          <Field label="SR / DSR" htmlFor="sf-rep" error={err("salesRepId")} className="sm:col-span-2">
            <Select id="sf-rep" value={v.salesRepId} onChange={(e) => setV({ ...v, salesRepId: e.target.value })}>
              <option value="">None</option>
              {reps.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.code})</option>)}
            </Select>
          </Field>
          {isOrder && (
            <Field label="Delivery date" htmlFor="sf-deliv-date" error={err("deliveryDate")}>
              <DateInput id="sf-deliv-date" min={v.date} value={v.deliveryDate ?? ""} onChange={(d) => setV({ ...v, deliveryDate: d })} />
            </Field>
          )}
          {fromOrder && <Alert tone="info" className="sm:col-span-2">From order {v.order!.orderNo}: invoice up to the quantity still pending on each line. Stock is checked when the invoice is posted.</Alert>}
          {walkIn && !isOrder && <Alert tone="info" className="sm:col-span-2">Walk-in Customer: cash only. The full amount is received when the invoice is posted.</Alert>}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Products" action={!settings.canChangeRate ? <span className="inline-flex items-center gap-1 text-xs text-zinc-500"><Lock className="h-3 w-3" />Rates follow the price list</span> : undefined} />
        <div className="border-b border-zinc-100 p-3">
          {fromOrder
            ? <p className="text-sm text-zinc-500">Only the order&apos;s products can be invoiced. Remove a line or lower its quantity to invoice part of the order.</p>
            : v.customer
            ? <SaleProductPicker customerId={v.customer.id} channel={v.channel} date={v.date} exclude={v.items.map((i) => i.productId)}
                onPick={(p) => setV({ ...v, items: [...v.items, { productId: p.id, code: p.code, name: p.name, unit: p.unit.shortName, allowDecimal: p.unit.allowDecimal, stock: p.stock, pending: p.pending, vatRate: p.vatRate, qty: "1", listRate: p.price, rate: p.price, discount: "0" }] })} />
            : <p className="text-sm text-zinc-500">Choose the customer first, so the right prices are used.</p>}
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500">
              <tr><th className="px-3 py-2 text-left">Product</th><th className="px-3 py-2 text-right">Qty</th><th className="px-3 py-2 text-right">Rate (৳)</th><th className="px-3 py-2 text-right">Discount (৳)</th><th className="px-3 py-2 text-right">Line total</th><th className="px-3 py-2"><span className="sr-only">Remove</span></th></tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {v.items.length === 0 && <tr><td colSpan={6} className="px-3 py-6 text-center text-zinc-500">No products yet.</td></tr>}
              {v.items.map((it, i) => {
                const over = !isOrder && num(it.qty) && Number(it.qty) > Number(it.stock);
                const overOrder = it.maxQty !== undefined && num(it.qty) && Number(it.qty) > Number(it.maxQty);
                return (
                  <tr key={it.productId}>
                    <td className="px-3 py-2">
                      <div className="font-medium text-zinc-900">{it.name}</div>
                      <div className={`text-xs ${over ? "text-red-600" : "text-zinc-500"}`}>{it.code} · in stock {formatNumber(it.stock, it.allowDecimal ? 3 : 0)} {it.unit}{isOrder && it.pending !== undefined ? ` · on open orders ${formatNumber(it.pending, it.allowDecimal ? 3 : 0)}` : ""}{over ? " · not enough stock" : ""}</div>
                      {it.maxQty !== undefined && <div className={`text-xs ${overOrder ? "text-red-600" : "text-zinc-500"}`}>pending on order {formatNumber(it.maxQty, it.allowDecimal ? 3 : 0)}</div>}
                    </td>
                    <td className="px-3 py-2"><div className="flex items-center justify-end gap-1"><Input aria-label={`Quantity of ${it.name}`} className="w-24 text-right" inputMode="decimal" value={it.qty} onChange={(e) => setItem(i, { qty: e.target.value })} /><span className="w-8 text-xs text-zinc-500">{it.unit}</span></div></td>
                    <td className="px-3 py-2 text-right">
                      <Input aria-label={`Rate of ${it.name}`} className="ml-auto w-28 text-right" inputMode="decimal" value={it.rate} readOnly={!settings.canChangeRate} onChange={(e) => setItem(i, { rate: e.target.value })} />
                      {it.rate !== it.listRate && <div className="text-xs text-amber-700">List ৳ {formatNumber(it.listRate, 2)}</div>}
                    </td>
                    <td className="px-3 py-2"><Input aria-label={`Discount on ${it.name}`} className="ml-auto w-24 text-right" inputMode="decimal" value={it.discount} onChange={(e) => setItem(i, { discount: e.target.value })} /></td>
                    <td className="px-3 py-2 text-right">{calc?.lines[i] ? formatBDT(calc.lines[i].lineTotal.toString(), { symbol: false }) : "—"}</td>
                    <td className="px-3 py-2 text-right"><Button type="button" variant="ghost" size="sm" aria-label={`Remove ${it.name}`} onClick={() => setV({ ...v, items: v.items.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardBody className="space-y-3">
            <Field label="Note" htmlFor="sf-note" error={err("note")}><Textarea id="sf-note" rows={3} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
            <p className="text-xs text-zinc-500">
              {isOrder ? "An order does not reserve stock and has no effect on the books. Confirm it, then make invoices from it; stock is checked when an invoice is posted." : <>A draft has no effect on stock or accounts. At posting the prices are checked again for the posting date, stock is taken out at its average cost, and any line sold below cost needs a second person&apos;s approval.</>}
            </p>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Totals" />
          <CardBody className="space-y-2 text-sm">
            <Row label={isOrder ? "Order total" : "Subtotal"} value={calc?.subtotal} strong={isOrder} />
            {!isOrder && <>
            <Amount id="sf-idisc" label="Invoice discount" value={v.invoiceDiscount} onChange={(x) => setV({ ...v, invoiceDiscount: x })} error={err("invoiceDiscount")} />
            {settings.vatEnabled && <Row label="VAT" value={calc?.vatAmount} />}
            <Amount id="sf-deliv" label="Delivery charge" value={v.deliveryCharge} onChange={(x) => setV({ ...v, deliveryCharge: x })} error={err("deliveryCharge")} />
            <Amount id="sf-round" label={`Round-off (±${settings.roundOffLimit})`} value={v.roundOff} onChange={(x) => setV({ ...v, roundOff: x })} error={err("roundOff")} />
            <Row label="Grand total" value={calc?.grandTotal} strong />
            </>}
            {calc?.errors.map((e) => <Alert key={e} tone="warning">{e}</Alert>)}
          </CardBody>
        </Card>
      </div>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => router.back()}>Cancel</Button>
        <Button type="submit" loading={s.busy} disabled={!v.items.length || !v.customer}>{id ? "Save draft" : "Save as draft"}</Button>
      </div>
    </form>
  );
}

function Amount({ id, label, value, onChange, error }: { id: string; label: string; value: string; onChange: (v: string) => void; error?: string[] }) {
  return (
    <div>
      <div className="flex items-center justify-between gap-2"><label htmlFor={id} className="text-zinc-600">{label}</label><Input id={id} inputMode="decimal" className="w-28 text-right" value={value} onChange={(e) => onChange(e.target.value)} /></div>
      {error && <p className="mt-1 text-right text-xs text-red-600">{error[0]}</p>}
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value?: { toString(): string }; strong?: boolean }) {
  return <div className={`flex justify-between ${strong ? "text-base font-semibold text-zinc-900" : "text-zinc-600"}`}><span>{label}</span><span>{value !== undefined ? formatBDT(value.toString()) : "—"}</span></div>;
}

/** Search-as-you-type picker used by invoice and order screens. */
function useSearch<T>(url: (q: string) => string | null, open: boolean, q: string) {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!open) return;
    const u = url(q);
    if (!u) return;
    const t = setTimeout(async () => {
      setLoading(true);
      try { setItems(await api<T[]>(u)); } catch { setItems([]); } finally { setLoading(false); }
    }, 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, open, url(q)]);
  return { items, loading };
}

export function CustomerPicker({ id, value, onPick }: { id: string; value: CustomerOpt | null; onPick: (c: CustomerOpt) => void }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const { items, loading } = useSearch<CustomerOpt>((x) => `/api/v1/customers/options?search=${encodeURIComponent(x)}`, open, q);
  useOutside(box, () => setOpen(false));
  const pick = (c: CustomerOpt) => { onPick(c); setQ(""); setOpen(false); };
  return (
    <div className="relative" ref={box}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden />
      <Input id={id} role="combobox" aria-expanded={open} aria-controls={listId} autoComplete="off" className="pl-9"
        placeholder={value ? `${value.name} (${value.code}) · ${value.mobile}` : "Search name, code or mobile"}
        value={open ? q : value ? `${value.name} (${value.code})` : q}
        onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === "Enter") { e.preventDefault(); if (items[active]) pick(items[active]); }
          if (e.key === "Escape") setOpen(false);
        }} />
      {open && (
        <ul id={listId} role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-zinc-200 bg-white py-1 shadow-lg">
          {loading && items.length === 0 && <li className="px-3 py-2 text-sm text-zinc-500">Searching…</li>}
          {!loading && items.length === 0 && <li className="px-3 py-2 text-sm text-zinc-500">No active customers found</li>}
          {items.map((c, i) => (
            <li key={c.id} role="option" aria-selected={i === active} className={`cursor-pointer px-3 py-2 text-sm ${i === active ? "bg-brand-50" : ""}`}
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(c); }}>
              <span className="font-medium text-zinc-900">{c.name}</span> <span className="text-xs text-zinc-500">{c.code} · {c.isWalkIn ? "cash only" : `${c.type.toLowerCase()} · ${c.mobile}`}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SaleProductPicker({ customerId, channel, date, exclude, onPick }: { customerId: string; channel: string; date: string; exclude: string[]; onPick: (p: ProductOpt) => void }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const { items, loading } = useSearch<ProductOpt>((x) => `/api/v1/sales/products?${new URLSearchParams({ search: x, customerId, channel, date })}`, open, q);
  useOutside(box, () => setOpen(false));
  const shown = items.filter((i) => !exclude.includes(i.id));
  const pick = (p: ProductOpt) => { onPick(p); setQ(""); setOpen(false); };
  return (
    <div className="relative" ref={box}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden />
      <Input role="combobox" aria-expanded={open} aria-controls={listId} aria-label="Add product" autoComplete="off" className="pl-9"
        placeholder="Add product: type name, code or scan barcode" value={q}
        onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, shown.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === "Enter") { e.preventDefault(); if (shown[active]) pick(shown[active]); }
          if (e.key === "Escape") setOpen(false);
        }} />
      {open && (
        <ul id={listId} role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-zinc-200 bg-white py-1 shadow-lg">
          {loading && shown.length === 0 && <li className="px-3 py-2 text-sm text-zinc-500">Searching…</li>}
          {!loading && shown.length === 0 && <li className="px-3 py-2 text-sm text-zinc-500">No active products found</li>}
          {shown.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === active} className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm ${i === active ? "bg-brand-50" : ""}`}
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(p); }}>
              <span><span className="font-medium text-zinc-900">{p.name}</span> <span className="text-xs text-zinc-500">{p.code}</span></span>
              <span className="text-xs text-zinc-500">৳ {formatNumber(p.price, 2)} · stock {Number(p.stock).toLocaleString("en-US", { maximumFractionDigits: 3 })} {p.unit.shortName}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function useOutside(ref: React.RefObject<HTMLElement | null>, fn: () => void) {
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) fn(); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  });
}
