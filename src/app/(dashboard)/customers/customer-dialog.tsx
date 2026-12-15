"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil, Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

export type CustomerFormValues = {
  code: string; name: string; businessName: string; mobile: string; email: string; address: string; area: string;
  type: string; defaultTier: string; creditLimit: string;
};
const empty: CustomerFormValues = { code: "", name: "", businessName: "", mobile: "", email: "", address: "", area: "", type: "RETAIL", defaultTier: "RETAIL", creditLimit: "0" };

/** Create or edit a customer. The Walk-in Customer shows only its descriptive fields (decision Q6). */
export function CustomerDialog({ customer, isWalkIn, label, onSaved }: { customer?: CustomerFormValues & { id: string }; isWalkIn?: boolean; label?: string; onSaved?: (id: string) => void }) {
  const initial = customer ?? empty;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<CustomerFormValues>(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const set = (k: keyof CustomerFormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const val = e.target.value;
    setV((o) => ({ ...o, [k]: val, ...(k === "type" && val !== "BOTH" ? { defaultTier: val } : {}) }));
  };
  const id = `cust-${customer?.id ?? "new"}`;
  const body = isWalkIn ? { name: v.name, address: v.address, area: v.area } : v;
  return (
    <>
      {customer
        ? <Button variant={label ? "outline" : "ghost"} size="sm" onClick={() => setOpen(true)} aria-label={`Edit ${customer.name}`}><Pencil className="h-4 w-4" />{label}</Button>
        : <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New customer</Button>}
      <Dialog open={open} onClose={close} title={customer ? `Edit ${customer.name}` : "New customer"} footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={id} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={id} noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api<{ id: string }>(customer ? `/api/v1/customers/${customer.id}` : "/api/v1/customers", { method: customer ? "PATCH" : "POST", body }), (r) => {
            close();
            if (onSaved) onSaved((r as { id: string }).id); else router.refresh();
          });
        }}>
          {s.error && <Alert tone="error" className="sm:col-span-2">{s.error}</Alert>}
          {isWalkIn && <Alert tone="info" className="sm:col-span-2">The Walk-in Customer is cash-only: its credit limit stays ৳0 and it cannot be made a credit customer or deactivated.</Alert>}
          <Field label="Name" htmlFor={`${id}-n`} error={s.fieldErrors.name} required><Input id={`${id}-n`} value={v.name} onChange={set("name")} /></Field>
          {!isWalkIn && <Field label="Code" htmlFor={`${id}-code`} error={s.fieldErrors.code} hint={customer ? undefined : "Blank = next code (C00001…)"}><Input id={`${id}-code`} value={v.code} onChange={set("code")} /></Field>}
          {!isWalkIn && <Field label="Business / shop name" htmlFor={`${id}-bn`} error={s.fieldErrors.businessName}><Input id={`${id}-bn`} value={v.businessName} onChange={set("businessName")} /></Field>}
          {!isWalkIn && <Field label="Mobile" htmlFor={`${id}-mob`} error={s.fieldErrors.mobile} required hint="e.g. 01712345678"><Input id={`${id}-mob`} inputMode="tel" value={v.mobile} onChange={set("mobile")} /></Field>}
          {!isWalkIn && <Field label="Email" htmlFor={`${id}-em`} error={s.fieldErrors.email}><Input id={`${id}-em`} type="email" value={v.email} onChange={set("email")} /></Field>}
          <Field label="Area / route" htmlFor={`${id}-ar`} error={s.fieldErrors.area}><Input id={`${id}-ar`} value={v.area} onChange={set("area")} /></Field>
          {!isWalkIn && <Field label="Type" htmlFor={`${id}-ty`} error={s.fieldErrors.type} required>
            <Select id={`${id}-ty`} value={v.type} onChange={set("type")}><option value="RETAIL">Retail</option><option value="WHOLESALE">Wholesale (dealer)</option><option value="BOTH">Both</option></Select>
          </Field>}
          {!isWalkIn && <Field label="Default price tier" htmlFor={`${id}-tier`} error={s.fieldErrors.defaultTier} required>
            <Select id={`${id}-tier`} value={v.defaultTier} onChange={set("defaultTier")} disabled={v.type !== "BOTH"}><option value="RETAIL">Retail price</option><option value="WHOLESALE">Wholesale price</option></Select>
          </Field>}
          {!isWalkIn && <Field label="Credit limit (৳)" htmlFor={`${id}-cl`} error={s.fieldErrors.creditLimit} hint="0 = cash only"><Input id={`${id}-cl`} inputMode="decimal" value={v.creditLimit} onChange={set("creditLimit")} /></Field>}
          <Field label="Address" htmlFor={`${id}-ad`} error={s.fieldErrors.address} className="sm:col-span-2"><Textarea id={`${id}-ad`} rows={2} value={v.address} onChange={set("address")} /></Field>
        </form>
      </Dialog>
    </>
  );
}

export function toFormValues(c: { id: string; code: string; name: string; businessName: string | null; mobile: string; email: string | null; address: string | null; area: string | null; type: string; defaultTier: string; creditLimit: { toString(): string } | string }) {
  return { id: c.id, code: c.code, name: c.name, businessName: c.businessName ?? "", mobile: c.mobile, email: c.email ?? "", address: c.address ?? "", area: c.area ?? "", type: c.type, defaultTier: c.defaultTier, creditLimit: c.creditLimit.toString() };
}
