"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { formatBDT, formatNumber } from "@/lib/money";
import { formatDate, todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { DateInput } from "@/components/ui/date-input";
import { Checkbox, Field, Input, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { CustomerPicker, type CustomerOpt } from "../../sales/sale-form";

type OpenInvoice = { id: string; invoiceNo: string; date: string; grandTotal: string; due: string };

/**
 * Field collection entry (C2). The SR / DSR is the customer's assigned rep, taken automatically (D3); the
 * entry stays pending, changes no balance, and is posted by another user with SR posting rights.
 */
export function FieldCollectionForm({ customer: initialCustomer }: { customer: CustomerOpt | null }) {
  const router = useRouter();
  const [customer, setCustomer] = useState<CustomerOpt | null>(initialCustomer);
  const [loaded, setLoaded] = useState<{ customerId: string; open: OpenInvoice[] } | null>(null);
  const [v, setV] = useState({ date: todayISO(), amount: "", reference: "", note: "" });
  const [chosen, setChosen] = useState<string[]>([]);
  const s = useSubmit();

  useEffect(() => {
    if (!customer || customer.isWalkIn) return;
    let live = true;
    api<{ open: OpenInvoice[] }>(`/api/v1/customers/${customer.id}/collection-state`).then((r) => { if (live) setLoaded({ customerId: customer.id, open: r.open }); }).catch(() => undefined);
    return () => { live = false; };
  }, [customer]);
  const open = customer && !customer.isWalkIn && loaded?.customerId === customer.id ? loaded.open : null;
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  return (
    <form noValidate className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      void s.run(() => api<{ id: string }>("/api/v1/field-collections", { body: { ...v, customerId: customer?.id ?? "", saleIds: chosen }, idempotent: true }), (r) => router.push(`/sr/field-collections/${r?.id}`));
    }}>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-4">
          <Field label="Customer" htmlFor="fc-cust" error={s.fieldErrors.customerId} required className="sm:col-span-2">
            <CustomerPicker id="fc-cust" value={customer} onPick={(c) => { setCustomer(c); setChosen([]); }} />
          </Field>
          <Field label="Date collected" htmlFor="fc-date" error={s.fieldErrors.date} required><DateInput id="fc-date" max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
          <Field label="Amount (৳)" htmlFor="fc-amt" error={s.fieldErrors.amount} required><Input id="fc-amt" inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
          <Field label="Reference" htmlFor="fc-ref" error={s.fieldErrors.reference} hint="Memo or slip no." className="sm:col-span-2"><Input id="fc-ref" value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
          <Field label="Note" htmlFor="fc-note" error={s.fieldErrors.note} className="sm:col-span-2"><Textarea id="fc-note" rows={1} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
          <p className="text-xs text-zinc-500 sm:col-span-4">The SR / DSR is the customer&apos;s assigned rep. Nothing is posted until another user with SR posting rights posts this entry; then the cash is the rep&apos;s to deposit, and the customer&apos;s dues go down.</p>
          {customer?.isWalkIn && <Alert tone="warning" className="sm:col-span-4">The Walk-in Customer pays in full at the sale and has no collections.</Alert>}
        </CardBody>
      </Card>
      {open && (
        <Card>
          <CardHeader title="Pay these invoices first (optional)" />
          <CardBody className="space-y-2">
            {open.length === 0 && <p className="text-sm text-zinc-500">No open invoices. The amount will stay as the customer&apos;s credit.</p>}
            {open.map((o) => (
              <Checkbox key={o.id} className="flex w-full" checked={chosen.includes(o.id)} onChange={() => toggle(o.id)}
                label={<span className="flex w-full justify-between gap-4 text-sm"><span>{o.invoiceNo} · {formatDate(o.date)}</span><span>due {formatBDT(o.due)} of {formatBDT(o.grandTotal)}</span></span>} />
            ))}
            {open.length > 0 && <p className="text-xs text-zinc-500">Total due ৳ {formatNumber(open.reduce((a, o) => a + Number(o.due), 0), 2)}. Ticked invoices are paid first when the entry is posted, then the oldest.</p>}
          </CardBody>
        </Card>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => router.back()}>Cancel</Button>
        <Button type="submit" loading={s.busy} disabled={!customer || customer.isWalkIn}>Save entry</Button>
      </div>
    </form>
  );
}
