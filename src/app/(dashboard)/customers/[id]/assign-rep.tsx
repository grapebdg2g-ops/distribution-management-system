"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { UserCheck } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

type Rep = { id: string; code: string; name: string; type: string };

/**
 * Assign, reassign or unassign the customer's SR/DSR (P5-Q4, B5; sr:EDIT). A reason is always required; the
 * current assignment is ended and the history kept. Posted invoices keep the rep they were posted with.
 */
export function AssignRepDialog({ customerId, customerName, currentRepId }: { customerId: string; customerName: string; currentRepId: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reps, setReps] = useState<Rep[] | null>(null);
  const [repId, setRepId] = useState("");
  const [reason, setReason] = useState("");
  const s = useSubmit();
  useEffect(() => {
    if (!open || reps) return;
    api<Rep[]>("/api/v1/sr/options").then(setReps).catch(() => setReps([]));
  }, [open, reps]);
  const close = () => { setOpen(false); setRepId(""); setReason(""); s.reset(); };
  const fid = `assign-${customerId}`;
  const unassign = repId === "__none";
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}><UserCheck className="h-4 w-4" />{currentRepId ? "Change SR / DSR" : "Assign SR / DSR"}</Button>
      <Dialog open={open} onClose={close} title={`SR / DSR for ${customerName}`}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={fid} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={fid} noValidate className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(`/api/v1/customers/${customerId}/assignment`, { method: "PUT", body: { repId: unassign ? null : repId, reason } }), () => { close(); router.refresh(); });
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <Alert tone="info">New invoices and collections take this SR / DSR automatically when they are posted. Invoices already posted keep their SR / DSR and commission.</Alert>
          <Field label="SR / DSR" htmlFor={`${fid}-rep`} error={s.fieldErrors.repId} required>
            <Select id={`${fid}-rep`} value={repId} onChange={(e) => setRepId(e.target.value)}>
              <option value="">Select…</option>
              {(reps ?? []).filter((r) => r.id !== currentRepId).map((r) => <option key={r.id} value={r.id}>{r.name} ({r.code} · {r.type})</option>)}
              {currentRepId && <option value="__none">No SR / DSR (end the current assignment)</option>}
            </Select>
          </Field>
          <Field label="Reason" htmlFor={`${fid}-reason`} error={s.fieldErrors.reason} required>
            <Textarea id={`${fid}-reason`} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </form>
      </Dialog>
    </>
  );
}
