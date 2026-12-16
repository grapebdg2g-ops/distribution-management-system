"use client";
import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

type V = { name: string; type: string; mobile: string; status: string };
const empty: V = { name: "", type: "SR", mobile: "", status: "ACTIVE" };

/** Minimal SR/DSR record (decision Q2): name, type, mobile and active status. */
export function RepDialog({ rep }: { rep?: V & { id: string; code: string } }) {
  const initial = rep ?? empty;
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<V>(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const set = (k: keyof V) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  const id = `rep-${rep?.id ?? "new"}`;
  return (
    <>
      {rep
        ? <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`Edit ${rep.name}`}><Pencil className="h-4 w-4" /></Button>
        : <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New SR / DSR</Button>}
      <Dialog open={open} onClose={close} size="sm" title={rep ? `Edit ${rep.name} (${rep.code})` : "New SR / DSR"} footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={id} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={id} noValidate className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(rep ? `/api/v1/sr/${rep.id}` : "/api/v1/sr", { method: rep ? "PATCH" : "POST", body: v }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <Field label="Name" htmlFor={`${id}-n`} error={s.fieldErrors.name} required><Input id={`${id}-n`} value={v.name} onChange={set("name")} /></Field>
          <Field label="Type" htmlFor={`${id}-t`} error={s.fieldErrors.type} required>
            <Select id={`${id}-t`} value={v.type} onChange={set("type")}><option value="SR">SR — Sales Representative</option><option value="DSR">DSR — Delivery Sales Representative</option></Select>
          </Field>
          <Field label="Mobile" htmlFor={`${id}-m`} error={s.fieldErrors.mobile} required hint="e.g. 01712345678"><Input id={`${id}-m`} inputMode="tel" value={v.mobile} onChange={set("mobile")} /></Field>
          <Field label="Status" htmlFor={`${id}-s`} hint="Inactive SR/DSRs cannot be chosen on new documents; old documents keep them.">
            <Select id={`${id}-s`} value={v.status} onChange={set("status")}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></Select>
          </Field>
        </form>
      </Dialog>
    </>
  );
}
