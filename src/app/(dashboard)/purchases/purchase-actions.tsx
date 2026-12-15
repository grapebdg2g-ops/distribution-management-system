"use client";
import { DateInput } from "@/components/ui/date-input";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Printer, Undo2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { OverdrawReason } from "@/components/forms/overdraw-reason";

type Opt = { id: string; name: string };

/** Post a draft purchase, optionally recording a payment made at the same time. */
export function PostPurchaseDialog({ id, grandTotal, accounts }: { id: string; grandTotal: string; accounts: Opt[] }) {
  const initial = { paidAmount: "0", moneyAccountId: accounts[0]?.id ?? "", reference: "", overdrawReason: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const [info, setInfo] = useState<string | null>(null);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  return (
    <>
      <Button onClick={() => { setInfo(null); setOpen(true); }}><CheckCircle2 className="h-4 w-4" />Post purchase</Button>
      {info && <Alert tone="warning" className="w-full">{info}</Alert>}
      <Dialog open={open} onClose={close} title="Post purchase" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={`post-${id}`} type="submit" loading={s.busy}>Post</Button></>}>
        <form id={`post-${id}`} noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => {
          e.preventDefault();
          void s.run(
            () => api<{ status: string; message?: string }>(`/api/v1/purchases/${id}/post`, { body: { ...v, moneyAccountId: Number(v.paidAmount) > 0 ? v.moneyAccountId : null }, idempotent: true }),
            (r) => { close(); if (r.status === "PENDING_APPROVAL") setInfo(r.message ?? "Sent for approval."); },
          );
        }}>
          {s.error && <Alert tone="error" className="sm:col-span-2">{s.error}</Alert>}
          <p className="text-sm text-zinc-600 sm:col-span-2">Posting adds the stock at landed cost and records ৳ {grandTotal} payable to the supplier. A posted purchase cannot be edited; mistakes are corrected by a return or a reversal.</p>
          <Field label="Paid now (৳)" htmlFor={`pp-amt-${id}`} error={s.fieldErrors.paidAmount} hint="0 = pay later"><Input id={`pp-amt-${id}`} inputMode="decimal" value={v.paidAmount} onChange={(e) => setV({ ...v, paidAmount: e.target.value })} /></Field>
          <Field label="Paid from" htmlFor={`pp-acc-${id}`} error={s.fieldErrors.moneyAccountId}>
            <Select id={`pp-acc-${id}`} value={v.moneyAccountId} disabled={!(Number(v.paidAmount) > 0)} onChange={(e) => setV({ ...v, moneyAccountId: e.target.value })}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          <OverdrawReason id={`pp-over-${id}`} className="sm:col-span-2" details={s.details} value={v.overdrawReason} onChange={(r) => setV({ ...v, overdrawReason: r })} error={s.fieldErrors.overdrawReason} />
          <Field label="Payment reference" htmlFor={`pp-ref-${id}`} error={s.fieldErrors.reference} className="sm:col-span-2"><Input id={`pp-ref-${id}`} value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
        </form>
      </Dialog>
    </>
  );
}

/** Reverse a posted document with an equal and opposite entry (never deleted). */
export function ReverseDialog({ path, what, note }: { path: string; what: string; note?: string }) {
  const initial = { date: todayISO(), reason: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><Undo2 className="h-4 w-4" />Reverse</Button>
      <Dialog open={open} onClose={close} size="sm" title={`Reverse ${what}`} footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button variant="danger" form={`rev-${path}`} type="submit" loading={s.busy}>Reverse</Button></>}>
        <form id={`rev-${path}`} noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); void s.run(() => api(path, { body: v, idempotent: true }), close); }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <p className="text-sm text-zinc-600">An equal and opposite entry is posted on the reversal date. The original stays on record. {note}</p>
          <Field label="Reversal date" htmlFor={`rev-d-${path}`} error={s.fieldErrors.date} required><DateInput id={`rev-d-${path}`} max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
          <Field label="Reason" htmlFor={`rev-r-${path}`} error={s.fieldErrors.reason} required><Textarea id={`rev-r-${path}`} rows={2} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>
        </form>
      </Dialog>
    </>
  );
}

export function PrintButton() {
  return <Button variant="outline" onClick={() => window.print()} className="print:hidden"><Printer className="h-4 w-4" />Print</Button>;
}

export function DeleteDraftButton({ path, back }: { path: string; back: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const s = useSubmit();
  return (
    <>
      <Button variant="ghost" className="text-red-600" onClick={() => setOpen(true)}>Delete draft</Button>
      <Dialog open={open} onClose={() => setOpen(false)} size="sm" title="Delete this draft?" footer={<><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button variant="danger" loading={s.busy} onClick={() => void s.run(() => api(path, { method: "DELETE" }), () => router.push(back))}>Delete</Button></>}>
        {s.error && <Alert tone="error" className="mb-3">{s.error}</Alert>}
        <p className="text-sm text-zinc-600">Drafts have no effect on stock or accounts and can be deleted.</p>
      </Dialog>
    </>
  );
}
