"use client";
import { useState } from "react";
import { Check, Send, X } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { BackdatedRetry } from "@/components/forms/backdated-retry";

/** Approve (posts immediately) or reject, with a note. `path` is the decision endpoint. */
export function DecisionButtons({ path, label }: { path: string; label: string }) {
  const [mode, setMode] = useState<null | "APPROVED" | "REJECTED">(null);
  const [note, setNote] = useState("");
  const s = useSubmit();
  const close = () => { setMode(null); setNote(""); s.reset(); };
  return (
    <>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => setMode("APPROVED")}><Check className="h-4 w-4" />Approve</Button>
        <Button size="sm" variant="outline" onClick={() => setMode("REJECTED")}><X className="h-4 w-4" />Reject</Button>
      </div>
      <Dialog open={mode !== null} onClose={close} size="sm" title={mode === "APPROVED" ? `Approve ${label}?` : `Reject ${label}?`} footer={<>
        <Button variant="outline" onClick={close}>Cancel</Button>
        <Button variant={mode === "REJECTED" ? "danger" : "primary"} loading={s.busy} onClick={() => void s.run(() => api(path, { body: { decision: mode, note }, idempotent: true }), close)}>{mode === "APPROVED" ? "Approve" : "Reject"}</Button>
      </>}>
        {s.error && <Alert tone="error" className="mb-3">{s.error}</Alert>}
        <p className="mb-3 text-sm text-zinc-600">{mode === "APPROVED" ? "Approving a stock adjustment, an opening-balance import, a journal voucher, a reversal, a period unlock, a year-end close or an SR / DSR reversal, write-off or offset applies it at once. Other requests let the requester post their document." : "The requester is notified with your reason."}</p>
        <Field label={mode === "REJECTED" ? "Reason" : "Note (optional)"} htmlFor={`dn-${path}`} error={s.fieldErrors.note} required={mode === "REJECTED"}>
          <Textarea id={`dn-${path}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </Dialog>
    </>
  );
}

export function SubmitForApproval({ id }: { id: string }) {
  const s = useSubmit();
  const submit = (useTodayDate = false) => void s.run(() => api(`/api/v1/stock-adjustments/${id}/submit`, { body: { useTodayDate } }));
  return (
    <div className="flex flex-col items-end gap-2">
      <Button loading={s.busy} onClick={() => submit()}><Send className="h-4 w-4" />Submit for approval</Button>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <BackdatedRetry details={s.details} busy={s.busy} action="submit" onRetry={() => submit(true)} />
    </div>
  );
}
