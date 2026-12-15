"use client";
import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

type V = { code: string; companyName: string; contactPerson: string; mobile: string; email: string; address: string; status: string };
const empty: V = { code: "", companyName: "", contactPerson: "", mobile: "", email: "", address: "", status: "ACTIVE" };

export function SupplierDialog({ supplier, label }: { supplier?: V & { id: string }; label?: string }) {
  const initial = supplier ?? empty;
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<V>(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const set = (k: keyof V) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const id = `sup-${supplier?.id ?? "new"}`;
  return (
    <>
      {supplier
        ? <Button variant={label ? "outline" : "ghost"} size="sm" onClick={() => setOpen(true)} aria-label={`Edit ${supplier.companyName}`}><Pencil className="h-4 w-4" />{label}</Button>
        : <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New supplier</Button>}
      <Dialog open={open} onClose={close} title={supplier ? `Edit ${supplier.companyName}` : "New supplier"} footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={id} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={id} noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(supplier ? `/api/v1/suppliers/${supplier.id}` : "/api/v1/suppliers", { method: supplier ? "PATCH" : "POST", body: v }), close);
        }}>
          {s.error && <Alert tone="error" className="sm:col-span-2">{s.error}</Alert>}
          <Field label="Company name" htmlFor={`${id}-cn`} error={s.fieldErrors.companyName} required><Input id={`${id}-cn`} value={v.companyName} onChange={set("companyName")} /></Field>
          <Field label="Code" htmlFor={`${id}-code`} error={s.fieldErrors.code} hint={supplier ? undefined : "Blank = next code (S00001…)"}><Input id={`${id}-code`} value={v.code} onChange={set("code")} /></Field>
          <Field label="Contact person" htmlFor={`${id}-cp`} error={s.fieldErrors.contactPerson}><Input id={`${id}-cp`} value={v.contactPerson} onChange={set("contactPerson")} /></Field>
          <Field label="Mobile" htmlFor={`${id}-mob`} error={s.fieldErrors.mobile} required hint="e.g. 01712345678"><Input id={`${id}-mob`} inputMode="tel" value={v.mobile} onChange={set("mobile")} /></Field>
          <Field label="Email" htmlFor={`${id}-em`} error={s.fieldErrors.email}><Input id={`${id}-em`} type="email" value={v.email} onChange={set("email")} /></Field>
          <Field label="Status" htmlFor={`${id}-st`}><Select id={`${id}-st`} value={v.status} onChange={set("status")}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></Select></Field>
          <Field label="Address" htmlFor={`${id}-ad`} error={s.fieldErrors.address} className="sm:col-span-2"><Textarea id={`${id}-ad`} rows={2} value={v.address} onChange={set("address")} /></Field>
        </form>
      </Dialog>
    </>
  );
}
