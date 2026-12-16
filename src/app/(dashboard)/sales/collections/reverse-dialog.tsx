"use client";
import { useState } from "react";
import { Undo2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { Field, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { OverdrawReason } from "@/components/forms/overdraw-reason";

export function ReverseCollectionDialog({ id }: { id: string }) {
  const initial = { date: todayISO(), reason: "", overdrawReason: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><Undo2 className="h-4 w-4" />Reverse</Button>
      <Dialog open={open} onClose={close} size="sm" title="Reverse collection" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button variant="danger" form={`rc-${id}`} type="submit" loading={s.busy}>Reverse</Button></>}>
        <form id={`rc-${id}`} noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); void s.run(() => api(`/api/v1/collections/${id}/reverse`, { body: { ...v, overdrawReason: v.overdrawReason || null }, idempotent: true }), close); }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <p className="text-sm text-zinc-600">The money goes back out of the account it came into, and the invoices it paid are due again. The receipt stays on record.</p>
          <Field label="Reversal date" htmlFor={`rc-d-${id}`} error={s.fieldErrors.date} required><DateInput id={`rc-d-${id}`} max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
          <Field label="Reason" htmlFor={`rc-r-${id}`} error={s.fieldErrors.reason} required><Textarea id={`rc-r-${id}`} rows={2} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>
          <OverdrawReason id={`rc-o-${id}`} details={s.details} value={v.overdrawReason} onChange={(r) => setV({ ...v, overdrawReason: r })} error={s.fieldErrors.overdrawReason} />
        </form>
      </Dialog>
    </>
  );
}
