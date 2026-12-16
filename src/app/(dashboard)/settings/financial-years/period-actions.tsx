"use client";
import { useState } from "react";
import { Lock, LockOpen, Archive } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { DateInput } from "@/components/ui/date-input";
import { useSubmit } from "@/components/forms/use-submit";
import { formatDate } from "@/lib/dates";

type Blocker = { kind: string; ref: string; date: string | null };

function BlockerList({ details }: { details: unknown }) {
  const list = (details as { blockers?: Blocker[] } | null)?.blockers;
  if (!list?.length) return null;
  return (
    <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs">
      {list.slice(0, 10).map((b, i) => <li key={i}>{b.kind} {b.ref}{b.date ? ` (${formatDate(b.date)})` : ""}</li>)}
      {list.length > 10 && <li>… and {list.length - 10} more</li>}
    </ul>
  );
}

/** D2, C4: move the lock date forward (accounting:APPROVE). */
export function LockDialog({ id, name, current, min, max }: { id: string; name: string; current: string | null; min: string; max: string }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(max);
  const s = useSubmit();
  const close = () => { setOpen(false); s.reset(); };
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}><Lock className="h-4 w-4" />Lock</Button>
      <Dialog open={open} onClose={close} title={`Lock ${name}`} size="sm"
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={`lock-${id}`} type="submit" loading={s.busy}>Lock</Button></>}>
        <form id={`lock-${id}`} className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); s.run(() => api(`/api/v1/financial-years/${id}/lock`, { body: { lockedThrough: date }, idempotent: true }), close); }}>
          {s.error && <Alert tone="error">{s.error}<BlockerList details={s.details} /></Alert>}
          <Field label="Lock through" htmlFor={`lock-date-${id}`} error={s.fieldErrors.lockedThrough} required
            hint={`Nothing can be posted on or before this date. ${current ? `Now locked through ${formatDate(current)}. ` : ""}The lock only moves forward; moving it back needs two Admins.`}>
            <DateInput id={`lock-date-${id}`} value={date} onChange={setDate} max={max} aria-label="Lock through" />
          </Field>
          <p className="text-xs text-zinc-500">Allowed: {formatDate(min)} to {formatDate(max)}. Drafts and pending approvals dated on or before it must be posted, deleted or decided first.</p>
        </form>
      </Dialog>
    </>
  );
}

/** D13: an Admin / Super Admin asks; another Admin / Super Admin approves in Accounting → Approvals. */
export function UnlockRequestDialog({ id, name, current, min }: { id: string; name: string; current: string; min: string }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const s = useSubmit();
  const close = () => { setOpen(false); setDate(""); setReason(""); s.reset(); };
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}><LockOpen className="h-4 w-4" />Request unlock</Button>
      <Dialog open={open} onClose={close} title={`Request unlock of ${name}`} size="sm"
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={`unlock-${id}`} type="submit" loading={s.busy}>Send for approval</Button></>}>
        <form id={`unlock-${id}`} className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); s.run(() => api(`/api/v1/financial-years/${id}/unlock-requests`, { body: { lockedThrough: date, reason }, idempotent: true }), close); }}>
          {s.error && <Alert tone="error">{s.error}<BlockerList details={s.details} /></Alert>}
          <p className="text-sm text-zinc-600">Locked through {formatDate(current)}. A second Admin or Super Admin must approve; you cannot approve your own request.</p>
          <Field label="New lock date" htmlFor={`unlock-date-${id}`} error={s.fieldErrors.lockedThrough} hint={`Before ${formatDate(current)}, from ${formatDate(min)}. Leave empty to remove the lock for the whole year.`}>
            <DateInput id={`unlock-date-${id}`} value={date} onChange={setDate} aria-label="New lock date" />
          </Field>
          <Field label="Reason" htmlFor={`unlock-reason-${id}`} error={s.fieldErrors.reason} required>
            <Textarea id={`unlock-reason-${id}`} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
          </Field>
        </form>
      </Dialog>
    </>
  );
}

/** D13, C6: ask to close the year (Admin / Super Admin); a second Admin approves. */
export function CloseRequestButton({ id, name, ready, warnings }: { id: string; name: string; ready: boolean; warnings: string[] }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const s = useSubmit();
  const close = () => { setOpen(false); setReason(""); s.reset(); };
  return (
    <>
      <Button disabled={!ready} onClick={() => setOpen(true)}><Archive className="h-4 w-4" />Request year-end close</Button>
      <Dialog open={open} onClose={close} title={`Close ${name}`} size="sm"
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={`close-${id}`} type="submit" loading={s.busy}>Send for approval</Button></>}>
        <form id={`close-${id}`} className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); s.run(() => api(`/api/v1/financial-years/${id}/close-requests`, { body: { reason }, idempotent: true }), close); }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <Alert tone="warning">A closed year can never be reopened. Its income and expense move to Retained Earnings and Drawings to Capital. A second Admin or Super Admin must approve.</Alert>
          {warnings.map((w) => <Alert key={w} tone="info">{w}</Alert>)}
          <Field label="Reason" htmlFor={`close-reason-${id}`} error={s.fieldErrors.reason} required>
            <Textarea id={`close-reason-${id}`} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
          </Field>
        </form>
      </Dialog>
    </>
  );
}
