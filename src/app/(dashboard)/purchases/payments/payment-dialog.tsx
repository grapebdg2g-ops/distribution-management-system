"use client";
import { DateInput } from "@/components/ui/date-input";
import { useState } from "react";
import { Banknote } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { OverdrawReason } from "@/components/forms/overdraw-reason";
import { todayISO } from "@/lib/dates";

type Opt = { id: string; name: string };

/**
 * Record a payment to a supplier. It is applied to the chosen purchase first, then to the oldest
 * unpaid purchases; anything left is held as an advance with the supplier.
 */
export function SupplierPaymentDialog({ suppliers, accounts, supplierId, purchaseId, due, label = "Pay supplier", variant = "primary" }: {
  suppliers: Opt[]; accounts: Opt[]; supplierId?: string; purchaseId?: string; due?: string; label?: string; variant?: "primary" | "outline";
}) {
  const initial = { supplierId: supplierId ?? "", date: todayISO(), moneyAccountId: accounts[0]?.id ?? "", amount: due ?? "", reference: "", note: "", confirmDuplicate: false, overdrawReason: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  const dupWarning = s.details?.code === "POSSIBLE_DUPLICATE";
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}><Banknote className="h-4 w-4" />{label}</Button>
      <Dialog open={open} onClose={close} title="Supplier payment" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form="supplier-payment" type="submit" loading={s.busy}>Record payment</Button></>}>
        <form id="supplier-payment" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api("/api/v1/supplier-payments", { body: { ...v, purchaseId: purchaseId ?? null }, idempotent: true }), close);
        }}>
          {s.error && <Alert tone={dupWarning ? "warning" : "error"} className="sm:col-span-2">{s.error}</Alert>}
          <OverdrawReason id="sp-over" className="sm:col-span-2" details={s.details} value={v.overdrawReason} onChange={(r) => setV({ ...v, overdrawReason: r })} error={s.fieldErrors.overdrawReason} />
          {dupWarning && <Checkbox className="sm:col-span-2" label="This is a separate payment: record it anyway" checked={v.confirmDuplicate} onChange={(e) => setV({ ...v, confirmDuplicate: e.target.checked })} />}
          <Field label="Supplier" htmlFor="sp-sup" error={s.fieldErrors.supplierId} required className="sm:col-span-2">
            <Select id="sp-sup" value={v.supplierId} onChange={set("supplierId")} disabled={!!supplierId}>
              <option value="">Select supplier</option>
              {suppliers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </Field>
          <Field label="Date" htmlFor="sp-date" error={s.fieldErrors.date} required><DateInput id="sp-date" max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
          <Field label="Amount (৳)" htmlFor="sp-amt" error={s.fieldErrors.amount} required hint={due ? `Due on this purchase: ৳ ${due}` : undefined}><Input id="sp-amt" inputMode="decimal" value={v.amount} onChange={set("amount")} /></Field>
          <Field label="Paid from" htmlFor="sp-acc" error={s.fieldErrors.moneyAccountId} required>
            <Select id="sp-acc" value={v.moneyAccountId} onChange={set("moneyAccountId")}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          <Field label="Reference" htmlFor="sp-ref" error={s.fieldErrors.reference} hint="Cheque / transaction no."><Input id="sp-ref" value={v.reference} onChange={set("reference")} /></Field>
          <Field label="Note" htmlFor="sp-note" error={s.fieldErrors.note} className="sm:col-span-2"><Input id="sp-note" value={v.note} onChange={set("note")} /></Field>
          <p className="text-xs text-zinc-500 sm:col-span-2">Applied to {purchaseId ? "this purchase first, then" : ""} the oldest unpaid purchases; any excess is kept as an advance with the supplier.</p>
        </form>
      </Dialog>
    </>
  );
}
