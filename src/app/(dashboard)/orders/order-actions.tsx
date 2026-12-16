"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, CheckCircle2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

export function ConfirmOrderButton({ id }: { id: string }) {
  const router = useRouter();
  const s = useSubmit();
  return (
    <div className="flex flex-col items-end gap-2">
      <Button loading={s.busy} onClick={() => void s.run(() => api(`/api/v1/orders/${id}/confirm`, { method: "POST", idempotent: true }), () => router.refresh())}>
        <CheckCircle2 className="h-4 w-4" />Confirm order
      </Button>
      {s.error && <Alert tone="error">{s.error}</Alert>}
    </div>
  );
}

export function CancelOrderDialog({ id }: { id: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const s = useSubmit();
  const close = () => { setOpen(false); setReason(""); s.reset(); };
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><Ban className="h-4 w-4" />Cancel order</Button>
      <Dialog open={open} onClose={close} size="sm" title="Cancel order" footer={<><Button variant="outline" onClick={close}>Keep order</Button><Button variant="danger" form={`co-${id}`} type="submit" loading={s.busy}>Cancel order</Button></>}>
        <form id={`co-${id}`} noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); void s.run(() => api(`/api/v1/orders/${id}/cancel`, { body: { reason }, idempotent: true }), () => { close(); router.refresh(); }); }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <p className="text-sm text-zinc-600">Nothing still pending on this order can be invoiced afterwards. Invoices already posted from it are not affected.</p>
          <Field label="Reason" htmlFor={`co-r-${id}`} error={s.fieldErrors.reason} required><Textarea id={`co-r-${id}`} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </form>
      </Dialog>
    </>
  );
}
