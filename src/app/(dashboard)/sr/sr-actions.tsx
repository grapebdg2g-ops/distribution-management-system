"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, CheckCircle2, Plus, Undo2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { formatBDT } from "@/lib/money";
import { todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { OverdrawReason } from "@/components/forms/overdraw-reason";

export type RepOpt = { id: string; code: string; name: string; type: string };
type Opt = { id: string; name: string };

/** C2: posting creates the receipt (Dr SR/DSR Receivable, Cr the customer) and allocates it. */
export function PostFieldCollectionButton({ id }: { id: string }) {
  const s = useSubmit();
  return (
    <div className="flex flex-col items-end gap-2">
      <Button loading={s.busy} onClick={() => void s.run(() => api(`/api/v1/field-collections/${id}/post`, { body: {}, idempotent: true }))}><CheckCircle2 className="h-4 w-4" />Post</Button>
      {s.error && <Alert tone="error" className="max-w-md">{s.error}</Alert>}
    </div>
  );
}

/** E2: a pending entry is cancelled with a reason; nothing was posted, so nothing is reversed. */
export function CancelFieldCollectionDialog({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const s = useSubmit();
  const close = () => { setOpen(false); setReason(""); s.reset(); };
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><Ban className="h-4 w-4" />Cancel entry</Button>
      <Dialog open={open} onClose={close} size="sm" title="Cancel field collection" footer={<><Button variant="outline" onClick={close}>Keep it</Button><Button variant="danger" form={`fcc-${id}`} type="submit" loading={s.busy}>Cancel entry</Button></>}>
        <form id={`fcc-${id}`} noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); void s.run(() => api(`/api/v1/field-collections/${id}/cancel`, { body: { reason }, idempotent: true }), close); }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <p className="text-sm text-zinc-600">The entry was never posted, so no account changes. It stays on record as cancelled.</p>
          <Field label="Reason" htmlFor={`fcc-r-${id}`} error={s.fieldErrors.reason} required><Textarea id={`fcc-r-${id}`} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </form>
      </Dialog>
    </>
  );
}

/**
 * E1 / C3 reversal. Up to the approval limit it is reversed at once by a user other than the poster;
 * above it an approval request is raised and the reversal is made when another approver approves it.
 */
export function SrReverseDialog({ path, title, needsApproval, threshold, explain, overdraw = false }: {
  path: string; title: string; needsApproval: boolean; threshold: string; explain: string; overdraw?: boolean;
}) {
  const initial = { reason: "", overdrawReason: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const [done, setDone] = useState<string | null>(null);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); setDone(null); s.reset(); };
  const submit = () => void s.run(
    () => api<{ status: string }>(path, { body: { reason: v.reason, overdrawReason: v.overdrawReason || null }, idempotent: true }),
    (r) => { if (r?.status === "PENDING_APPROVAL") setDone("The reversal request was sent for approval. It is made when another approver approves it."); else close(); },
  );
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><Undo2 className="h-4 w-4" />{needsApproval ? "Request reversal" : "Reverse"}</Button>
      <Dialog open={open} onClose={close} size="sm" title={title} footer={done ? <Button onClick={close}>Close</Button> : <><Button variant="outline" onClick={close}>Cancel</Button><Button variant="danger" form={`srr-${path}`} type="submit" loading={s.busy}>{needsApproval ? "Send for approval" : "Reverse"}</Button></>}>
        {done ? <Alert tone="success">{done}</Alert> : (
          <form id={`srr-${path}`} noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
            {s.error && <Alert tone="error">{s.error}</Alert>}
            <p className="text-sm text-zinc-600">{explain}</p>
            <p className="text-xs text-zinc-500">{needsApproval
              ? `The amount is above the approval limit of ${formatBDT(threshold)}, so another user with SR and accounting approval rights must approve it.`
              : `Up to ${formatBDT(threshold)} the reversal is made at once. The user who posted the document cannot reverse it.`}</p>
            <Field label="Reason" htmlFor={`srr-r-${path}`} error={s.fieldErrors.reason} required><Textarea id={`srr-r-${path}`} rows={2} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>
            {overdraw && <OverdrawReason id={`srr-o-${path}`} details={s.details} value={v.overdrawReason} onChange={(r) => setV({ ...v, overdrawReason: r })} error={s.fieldErrors.overdrawReason} />}
          </form>
        )}
      </Dialog>
    </>
  );
}

/** C3: an SR/DSR hands field cash to the office; Dr the cash / bank account, Cr the rep's SR/DSR Receivable. */
export function DepositDialog({ reps, accounts }: { reps: RepOpt[]; accounts: Opt[] }) {
  const router = useRouter();
  const initial = { date: todayISO(), repId: reps[0]?.id ?? "", moneyAccountId: accounts[0]?.id ?? "", amount: "", reference: "", note: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  return (
    <>
      <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />Record deposit</Button>
      <Dialog open={open} onClose={close} title="Record SR / DSR deposit" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form="srd-form" type="submit" loading={s.busy}>Post deposit</Button></>}>
        <form id="srd-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void s.run(() => api<{ id: string }>("/api/v1/sr-deposits", { body: v, idempotent: true }), (r) => { close(); router.push(`/sr/deposits/${r?.id}`); }); }}>
          {s.error && <Alert tone="error" className="sm:col-span-2">{s.error}</Alert>}
          <Field label="SR / DSR" htmlFor="srd-rep" error={s.fieldErrors.repId} required>
            <Select id="srd-rep" value={v.repId} onChange={(e) => setV({ ...v, repId: e.target.value })}>{reps.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.code})</option>)}</Select>
          </Field>
          <Field label="Date" htmlFor="srd-date" error={s.fieldErrors.date} required><DateInput id="srd-date" max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
          <Field label="Deposited into" htmlFor="srd-acc" error={s.fieldErrors.moneyAccountId} required>
            <Select id="srd-acc" value={v.moneyAccountId} onChange={(e) => setV({ ...v, moneyAccountId: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
          </Field>
          <Field label="Amount (৳)" htmlFor="srd-amt" error={s.fieldErrors.amount} required><Input id="srd-amt" inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
          <Field label="Reference" htmlFor="srd-ref" error={s.fieldErrors.reference}><Input id="srd-ref" value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
          <Field label="Note" htmlFor="srd-note" error={s.fieldErrors.note}><Input id="srd-note" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
          <p className="text-xs text-zinc-500 sm:col-span-2">The deposit cannot be more than the cash the SR / DSR holds (their SR / DSR Receivable balance).</p>
        </form>
      </Dialog>
    </>
  );
}

/** Shortage write-off or commission offset: requested here, posted only when another approver approves it. */
export function AdjustmentDialog({ kind, reps }: { kind: "writeOff" | "offset"; reps: RepOpt[] }) {
  const initial = { date: todayISO(), repId: reps[0]?.id ?? "", amount: "", reason: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const [done, setDone] = useState(false);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); setDone(false); s.reset(); };
  const path = kind === "writeOff" ? "/api/v1/sr-write-offs" : "/api/v1/commission-offsets";
  const title = kind === "writeOff" ? "Request shortage write-off" : "Request commission offset";
  return (
    <>
      <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{title}</Button>
      <Dialog open={open} onClose={close} title={title} footer={done ? <Button onClick={close}>Close</Button> : <><Button variant="outline" onClick={close}>Cancel</Button><Button form={`adj-${kind}`} type="submit" loading={s.busy}>Send for approval</Button></>}>
        {done ? <Alert tone="success">The request was sent for approval. It posts when another approver approves it.</Alert> : (
          <form id={`adj-${kind}`} noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void s.run(() => api(path, { body: v, idempotent: true }), () => setDone(true)); }}>
            {s.error && <Alert tone="error" className="sm:col-span-2">{s.error}</Alert>}
            <Field label="SR / DSR" htmlFor={`adj-rep-${kind}`} error={s.fieldErrors.repId} required>
              <Select id={`adj-rep-${kind}`} value={v.repId} onChange={(e) => setV({ ...v, repId: e.target.value })}>{reps.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.code})</option>)}</Select>
            </Field>
            <Field label="Date" htmlFor={`adj-date-${kind}`} error={s.fieldErrors.date} required><DateInput id={`adj-date-${kind}`} max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
            <Field label="Amount (৳)" htmlFor={`adj-amt-${kind}`} error={s.fieldErrors.amount} required><Input id={`adj-amt-${kind}`} inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
            <Field label="Reason" htmlFor={`adj-reason-${kind}`} error={s.fieldErrors.reason} required className="sm:col-span-2"><Textarea id={`adj-reason-${kind}`} rows={2} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>
            <p className="text-xs text-zinc-500 sm:col-span-2">{kind === "writeOff"
              ? "Dr SR Shortage Write-off, Cr the rep's SR / DSR Receivable. It cannot be more than the cash the rep holds."
              : "Dr the rep's Commission Payable, Cr the rep's SR / DSR Receivable. It cannot be more than either balance."}</p>
          </form>
        )}
      </Dialog>
    </>
  );
}
