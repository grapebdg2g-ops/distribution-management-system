"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { formatBDT, formatNumber } from "@/lib/money";
import { formatDate, todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { DateInput } from "@/components/ui/date-input";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { CustomerPicker, type CustomerOpt, type RepOpt } from "../sale-form";

type Opt = { id: string; name: string };
type OpenInvoice = { id: string; invoiceNo: string; date: string; grandTotal: string; due: string };
type State = { credit: string; open: OpenInvoice[] };

/**
 * Money received from a customer. Allocation: ticked invoices first (in the order ticked), then
 * oldest first, unless "only the ticked invoices" is chosen; the rest stays as the customer's credit.
 */
export function CollectionForm({ accounts, reps, customer: initialCustomer, preselect }: { accounts: Opt[]; reps: RepOpt[]; customer: CustomerOpt | null; preselect?: string }) {
  const router = useRouter();
  const [customer, setCustomer] = useState<CustomerOpt | null>(initialCustomer);
  const [loaded, setLoaded] = useState<(State & { customerId: string }) | null>(null);
  const [v, setV] = useState({ date: todayISO(), moneyAccountId: accounts[0]?.id ?? "", amount: "", collectedByRepId: "", reference: "", note: "", onlyChosen: false });
  const [chosen, setChosen] = useState<string[]>(preselect ? [preselect] : []);
  const s = useSubmit();

  useEffect(() => {
    if (!customer || customer.isWalkIn) return;
    let live = true;
    api<State>(`/api/v1/customers/${customer.id}/collection-state`).then((r) => { if (live) setLoaded({ ...r, customerId: customer.id }); }).catch(() => undefined);
    return () => { live = false; };
  }, [customer]);
  const state = customer && !customer.isWalkIn && loaded?.customerId === customer.id ? loaded : null;

  const totalDue = state?.open.reduce((a, o) => a + Number(o.due), 0) ?? 0;
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  const duplicate = s.details?.code === "DUPLICATE_COLLECTION";

  const save = (confirmDuplicate = false) => void s.run(
    () => api<{ id: string }>("/api/v1/collections", { body: { ...v, customerId: customer?.id ?? "", collectedByRepId: v.collectedByRepId || null, saleIds: chosen, confirmDuplicate }, idempotent: true }),
    (r) => router.push(`/sales/collections/${r?.id}`),
  );

  return (
    <form noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
      {s.error && <Alert tone={duplicate ? "warning" : "error"}>{s.error}</Alert>}
      {duplicate && <Button type="button" variant="outline" loading={s.busy} onClick={() => save(true)}>Yes, record it again</Button>}
      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-4">
          <Field label="Customer" htmlFor="cf-cust" error={s.fieldErrors.customerId} required className="sm:col-span-2">
            <CustomerPicker id="cf-cust" value={customer} onPick={(c) => { setCustomer(c); setChosen([]); }} />
          </Field>
          <Field label="Date" htmlFor="cf-date" error={s.fieldErrors.date} required><DateInput id="cf-date" max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
          <Field label="Amount (৳)" htmlFor="cf-amt" error={s.fieldErrors.amount} required><Input id="cf-amt" inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
          <Field label="Received into" htmlFor="cf-acc" error={s.fieldErrors.moneyAccountId} required>
            <Select id="cf-acc" value={v.moneyAccountId} onChange={(e) => setV({ ...v, moneyAccountId: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
          </Field>
          <Field label="Collected by (SR / DSR)" htmlFor="cf-rep" error={s.fieldErrors.collectedByRepId}>
            <Select id="cf-rep" value={v.collectedByRepId} onChange={(e) => setV({ ...v, collectedByRepId: e.target.value })}>
              <option value="">Office</option>
              {reps.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.code})</option>)}
            </Select>
          </Field>
          <Field label="Reference" htmlFor="cf-ref" error={s.fieldErrors.reference} hint="Cheque, bKash or bank transaction no."><Input id="cf-ref" value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
          <Field label="Note" htmlFor="cf-note" error={s.fieldErrors.note}><Textarea id="cf-note" rows={1} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
          {customer?.isWalkIn && <Alert tone="warning" className="sm:col-span-4">The Walk-in Customer pays in full at the sale and has no collections.</Alert>}
        </CardBody>
      </Card>

      {state && (
        <Card>
          <CardHeader title="Open invoices" action={<span className="text-xs text-zinc-500">Due ৳ {formatNumber(totalDue, 2)}{Number(state.credit) > 0 ? ` · unallocated credit ৳ ${formatNumber(state.credit, 2)}` : ""}</span>} />
          <CardBody className="space-y-2">
            {state.open.length === 0 && <p className="text-sm text-zinc-500">No open invoices. The whole amount will stay as the customer&apos;s credit (advance).</p>}
            {state.open.map((o) => (
              <Checkbox key={o.id} className="flex w-full" checked={chosen.includes(o.id)} onChange={() => toggle(o.id)}
                label={<span className="flex w-full justify-between gap-4 text-sm"><span>{o.invoiceNo} · {formatDate(o.date)}</span><span>due {formatBDT(o.due)} of {formatBDT(o.grandTotal)}</span></span>} />
            ))}
            {state.open.length > 0 && (
              <>
                <hr className="border-zinc-100" />
                <Checkbox checked={v.onlyChosen} onChange={(e) => setV({ ...v, onlyChosen: e.target.checked })} label="Allocate only to the ticked invoices (keep the rest as credit)" />
                <p className="text-xs text-zinc-500">Ticked invoices are paid first, in the order ticked; then the oldest. Anything left over stays as the customer&apos;s credit.</p>
              </>
            )}
          </CardBody>
        </Card>
      )}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => router.back()}>Cancel</Button>
        <Button type="submit" loading={s.busy} disabled={!customer || customer.isWalkIn}>Record collection</Button>
      </div>
    </form>
  );
}

/** Apply a customer's unallocated collections to open invoices (oldest first). */
export function ApplyCreditButton({ customerId, credit }: { customerId: string; credit: string }) {
  const s = useSubmit();
  return (
    <div className="flex flex-col items-end gap-1">
      <Button variant="outline" loading={s.busy} onClick={() => void s.run(() => api(`/api/v1/customers/${customerId}/allocate-credit`, { body: {}, idempotent: true }))}>Apply credit ৳ {formatNumber(credit, 2)} to open invoices</Button>
      {s.error && <Alert tone="error">{s.error}</Alert>}
    </div>
  );
}
