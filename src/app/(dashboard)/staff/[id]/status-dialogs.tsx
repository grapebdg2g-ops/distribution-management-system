"use client";
import { useState } from "react";
import { UserMinus, UserCheck } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { DateInput } from "@/components/ui/date-input";
import { useSubmit } from "@/components/forms/use-submit";
import { profileBody, type ProfileValues } from "../employee-form";

type P = { id: string; name: string; version: string; values: ProfileValues };

/** Deactivate: the exit date (P2) and a reason are required; the database refuses an inactive employee without one. */
export function DeactivateEmployee({ id, name, version, values }: P) {
  const [open, setOpen] = useState(false);
  const [exitDate, setExitDate] = useState(values.exitDate);
  const [reason, setReason] = useState("");
  const s = useSubmit();
  const close = () => { setOpen(false); setExitDate(values.exitDate); setReason(""); s.reset(); };
  const fid = `deact-${id}`;
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><UserMinus className="h-4 w-4" />Deactivate</Button>
      <Dialog open={open} onClose={close} title={`Deactivate ${name}`} size="sm"
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={fid} type="submit" variant="danger" loading={s.busy}>Deactivate</Button></>}>
        <form id={fid} noValidate className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(`/api/v1/employees/${id}`, { method: "PATCH", body: { ...profileBody(values), status: "INACTIVE", exitDate: exitDate || null, reason, expectedUpdatedAt: version } }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <p className="text-sm text-zinc-600">The employee stays on record with their history; they are never deleted.</p>
          <Field label="Exit date" htmlFor={`${fid}-x`} error={s.fieldErrors.exitDate} required>
            <DateInput id={`${fid}-x`} value={exitDate} onChange={setExitDate} aria-invalid={!!s.fieldErrors.exitDate} />
          </Field>
          <Field label="Reason" htmlFor={`${fid}-r`} error={s.fieldErrors.reason} required>
            <Input id={`${fid}-r`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          </Field>
        </form>
      </Dialog>
    </>
  );
}

/** Reactivate an inactive employee (the exit date is kept; it can be cleared on the profile afterwards). */
export function ReactivateEmployee({ id, name, version, values }: P) {
  const [open, setOpen] = useState(false);
  const s = useSubmit();
  const close = () => { setOpen(false); s.reset(); };
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><UserCheck className="h-4 w-4" />Reactivate</Button>
      <Dialog open={open} onClose={close} title={`Reactivate ${name}`} size="sm"
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button loading={s.busy} onClick={() => void s.run(() => api(`/api/v1/employees/${id}`, { method: "PATCH", body: { ...profileBody(values), status: "ACTIVE", expectedUpdatedAt: version } }), close)}>Reactivate</Button></>}>
        {s.error && <Alert tone="error" className="mb-3">{s.error}</Alert>}
        <p className="text-sm text-zinc-600">{name} becomes active again. The recorded exit date is kept until you clear it on the profile.</p>
      </Dialog>
    </>
  );
}
