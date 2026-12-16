"use client";
import { useState } from "react";
import { CheckCircle2, ShieldQuestion, Truck, Undo } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { BackdatedRetry } from "@/components/forms/backdated-retry";

type Opt = { id: string; name: string };

/**
 * Post a draft invoice. A walk-in invoice is paid in full (decision Q6); others may take a part
 * payment at sale. If prices changed since the draft, the server saves the new prices and asks the
 * user to look at the new total before posting again.
 */
export function PostSaleDialog({ id, grandTotal, accounts, walkIn }: { id: string; grandTotal: string; accounts: Opt[]; walkIn: boolean }) {
  const initial = { paidAmount: walkIn ? grandTotal : "0", moneyAccountId: accounts[0]?.id ?? "", reference: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const post = (useTodayDate = false) => void s.run(
    () => api(`/api/v1/sales/${id}/post`, { body: { ...v, useTodayDate, moneyAccountId: Number(v.paidAmount) > 0 ? v.moneyAccountId : null }, idempotent: true }),
    close,
  );
  const pricesChanged = s.details?.code === "PRICES_UPDATED";
  return (
    <>
      <Button onClick={() => setOpen(true)}><CheckCircle2 className="h-4 w-4" />Post invoice</Button>
      <Dialog open={open} onClose={close} title="Post invoice" footer={<><Button variant="outline" onClick={close}>{pricesChanged ? "Close and review" : "Cancel"}</Button><Button form={`post-${id}`} type="submit" loading={s.busy}>Post</Button></>}>
        <form id={`post-${id}`} noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); post(); }}>
          {s.error && <Alert tone={pricesChanged ? "warning" : "error"} className="sm:col-span-2">{s.error}</Alert>}
          {s.details?.code === "BACKDATED_STOCK_REJECTED" && <div className="sm:col-span-2"><BackdatedRetry details={s.details} busy={s.busy} onRetry={() => post(true)} /></div>}
          <p className="text-sm text-zinc-600 sm:col-span-2">
            Posting takes the stock out at its average cost and records ৳ {grandTotal}{walkIn ? ", received in full now" : " on the customer's account"}. A posted invoice cannot be edited; mistakes are corrected by a sales return or a reversal.
          </p>
          <Field label={walkIn ? "Received now (৳)" : "Paid now (৳)"} htmlFor={`sp-amt-${id}`} error={s.fieldErrors.paidAmount} hint={walkIn ? "Walk-in: the full amount" : "0 = on credit"}>
            <Input id={`sp-amt-${id}`} inputMode="decimal" value={v.paidAmount} readOnly={walkIn} onChange={(e) => setV({ ...v, paidAmount: e.target.value })} />
          </Field>
          <Field label="Received into" htmlFor={`sp-acc-${id}`} error={s.fieldErrors.moneyAccountId}>
            <Select id={`sp-acc-${id}`} value={v.moneyAccountId} disabled={!(Number(v.paidAmount) > 0)} onChange={(e) => setV({ ...v, moneyAccountId: e.target.value })}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          <Field label="Payment reference" htmlFor={`sp-ref-${id}`} error={s.fieldErrors.reference} className="sm:col-span-2"><Input id={`sp-ref-${id}`} value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
        </form>
      </Dialog>
    </>
  );
}

/** Ask a second person to approve a below-cost price or a credit-limit override. */
export function RequestApprovalDialog({ id, type, label }: { id: string; type: "PRICE_BELOW_COST" | "CREDIT_LIMIT_OVERRIDE"; label: string }) {
  const initial = { reason: "", paidAmount: "0" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><ShieldQuestion className="h-4 w-4" />{label}</Button>
      <Dialog open={open} onClose={close} size="sm" title={label} footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={`ra-${type}-${id}`} type="submit" loading={s.busy}>Send request</Button></>}>
        <form id={`ra-${type}-${id}`} noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); void s.run(() => api(`/api/v1/sales/${id}/request-approval`, { body: { type, ...v }, idempotent: true }), close); }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <p className="text-sm text-zinc-600">
            Another user with sales approval rights decides it. You cannot approve your own request, and the approver cannot post this invoice. The draft is locked while the request waits; editing it later cancels an approval.
          </p>
          {type === "CREDIT_LIMIT_OVERRIDE" && (
            <Field label="Will be paid at posting (৳)" htmlFor={`ra-paid-${id}`} error={s.fieldErrors.paidAmount} hint="So the approver sees the real amount on credit">
              <Input id={`ra-paid-${id}`} inputMode="decimal" value={v.paidAmount} onChange={(e) => setV({ ...v, paidAmount: e.target.value })} />
            </Field>
          )}
          <Field label="Reason" htmlFor={`ra-r-${type}-${id}`} error={s.fieldErrors.reason} required><Textarea id={`ra-r-${type}-${id}`} rows={2} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>
        </form>
      </Dialog>
    </>
  );
}

export function WithdrawApprovalsButton({ id }: { id: string }) {
  const s = useSubmit();
  return (
    <div className="flex flex-col items-end gap-1">
      <Button variant="outline" loading={s.busy} onClick={() => void s.run(() => api(`/api/v1/sales/${id}/withdraw-approvals`, { body: {} }))}><Undo className="h-4 w-4" />Withdraw request</Button>
      {s.error && <Alert tone="error">{s.error}</Alert>}
    </div>
  );
}

const NEXT: Record<string, { status: string; label: string }[]> = {
  PENDING: [{ status: "PACKED", label: "Packed" }, { status: "DISPATCHED", label: "Dispatched" }, { status: "DELIVERED", label: "Delivered" }],
  PACKED: [{ status: "DISPATCHED", label: "Dispatched" }, { status: "DELIVERED", label: "Delivered" }],
  DISPATCHED: [{ status: "DELIVERED", label: "Delivered" }],
  DELIVERED: [],
};

/** Delivery status moves forward only; it does not move stock (stock left at posting). */
export function DeliveryDialog({ id, current }: { id: string; current: string }) {
  const options = NEXT[current] ?? [];
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState(options[0]?.status ?? "");
  const s = useSubmit();
  const close = () => { setOpen(false); s.reset(); };
  if (!options.length) return null;
  return (
    <>
      <Button variant="outline" onClick={() => { setStatus(options[0].status); setOpen(true); }}><Truck className="h-4 w-4" />Delivery</Button>
      <Dialog open={open} onClose={close} size="sm" title="Update delivery status" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button loading={s.busy} onClick={() => void s.run(() => api(`/api/v1/sales/${id}/delivery`, { body: { status } }), close)}>Save</Button></>}>
        {s.error && <Alert tone="error" className="mb-3">{s.error}</Alert>}
        <Field label="New status" htmlFor={`dl-${id}`}>
          <Select id={`dl-${id}`} value={status} onChange={(e) => setStatus(e.target.value)}>
            {options.map((o) => <option key={o.status} value={o.status}>{o.label}</option>)}
          </Select>
        </Field>
        <p className="mt-3 text-xs text-zinc-500">Status only moves forward. “Delivered” records you and the time.</p>
      </Dialog>
    </>
  );
}
