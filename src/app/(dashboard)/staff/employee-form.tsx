"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { DateInput } from "@/components/ui/date-input";
import { useSubmit } from "@/components/forms/use-submit";

/** The editable profile fields (no NID, no salary: S13, B2). Empty string = none. */
export type ProfileValues = {
  name: string; designation: string; department: string; mobile: string; email: string; address: string;
  joinDate: string; exitDate: string; status: "ACTIVE" | "INACTIVE";
};
export type EmployeeFormProps = {
  employee?: ProfileValues & { id: string; version: string; rep: { id: string; code: string } | null };
};

const empty: ProfileValues = { name: "", designation: "", department: "", mobile: "", email: "", address: "", joinDate: "", exitDate: "", status: "ACTIVE" };

/** The request body for a profile (every field: the API replaces the profile). */
export const profileBody = (v: ProfileValues) => ({
  name: v.name, designation: v.designation, department: v.department, mobile: v.mobile, email: v.email, address: v.address,
  joinDate: v.joinDate || null, exitDate: v.exitDate || null, status: v.status,
});

/**
 * New employee or profile edit. Status is changed with Deactivate / Reactivate on the profile (the exit date and a
 * reason are asked there, P2); a new employee may be entered as inactive only with an exit date. For an SR/DSR, name,
 * mobile, designation and status are read-only here (edited on the SR/DSR page).
 */
export function EmployeeForm({ employee }: EmployeeFormProps) {
  const router = useRouter();
  const initial: ProfileValues = employee ? { ...employee } : empty;
  const [v, setV] = useState<ProfileValues>(initial);
  const [reason, setReason] = useState("");
  const s = useSubmit();
  const set = (k: keyof ProfileValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const rep = employee?.rep ?? null;
  const id = `emp-${employee?.id ?? "new"}`;
  const inactiveNew = !employee && v.status === "INACTIVE";
  return (
    <form id={id} noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault();
      const body = { ...profileBody(v), ...(inactiveNew ? { reason } : {}), ...(employee ? { expectedUpdatedAt: employee.version } : {}) };
      void s.run(
        () => api<{ id: string }>(employee ? `/api/v1/employees/${employee.id}` : "/api/v1/employees", { method: employee ? "PATCH" : "POST", body }),
        (r) => { if (!employee) router.push(`/staff/${r.id}`); },
      );
    }}>
      {s.error && <Alert tone="error" className="sm:col-span-2">{s.error}</Alert>}
      {rep && <Alert tone="info" className="sm:col-span-2">This employee is an SR/DSR ({rep.code}). Name, mobile, designation and status are changed on the <Link href={`/sr/${rep.id}`} className="font-medium underline">SR/DSR page</Link>.</Alert>}
      <Field label="Name" htmlFor={`${id}-n`} error={s.fieldErrors.name} required><Input id={`${id}-n`} value={v.name} onChange={set("name")} disabled={!!rep} /></Field>
      <Field label="Designation" htmlFor={`${id}-ds`} error={s.fieldErrors.designation}><Input id={`${id}-ds`} value={v.designation} onChange={set("designation")} disabled={!!rep} maxLength={80} /></Field>
      <Field label="Department" htmlFor={`${id}-dp`} error={s.fieldErrors.department} hint="Optional, up to 80 characters"><Input id={`${id}-dp`} value={v.department} onChange={set("department")} maxLength={80} /></Field>
      <Field label="Mobile" htmlFor={`${id}-m`} error={s.fieldErrors.mobile} hint="e.g. 01712345678"><Input id={`${id}-m`} inputMode="tel" value={v.mobile} onChange={set("mobile")} disabled={!!rep} /></Field>
      <Field label="Email" htmlFor={`${id}-e`} error={s.fieldErrors.email}><Input id={`${id}-e`} type="email" value={v.email} onChange={set("email")} /></Field>
      <Field label="Join date" htmlFor={`${id}-j`} error={s.fieldErrors.joinDate}><DateInput id={`${id}-j`} value={v.joinDate} onChange={(x) => setV({ ...v, joinDate: x })} aria-invalid={!!s.fieldErrors.joinDate} /></Field>
      {!employee && (
        <Field label="Status" htmlFor={`${id}-st`} error={s.fieldErrors.status}>
          <Select id={`${id}-st`} value={v.status} onChange={set("status")}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive (former employee)</option></Select>
        </Field>
      )}
      {(inactiveNew || (employee && (v.status === "INACTIVE" || v.exitDate))) && (
        <Field label="Exit date" htmlFor={`${id}-x`} error={s.fieldErrors.exitDate} required={v.status === "INACTIVE"}>
          <DateInput id={`${id}-x`} value={v.exitDate} onChange={(x) => setV({ ...v, exitDate: x })} aria-invalid={!!s.fieldErrors.exitDate} />
        </Field>
      )}
      {inactiveNew && <Field label="Reason" htmlFor={`${id}-r`} error={s.fieldErrors.reason}><Input id={`${id}-r`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>}
      <Field label="Address" htmlFor={`${id}-a`} error={s.fieldErrors.address} className="sm:col-span-2"><Textarea id={`${id}-a`} rows={2} value={v.address} onChange={set("address")} maxLength={300} /></Field>
      <div className="flex justify-end gap-2 sm:col-span-2">
        {employee
          ? <Button variant="outline" type="button" onClick={() => { setV(initial); s.reset(); }}>Reset</Button>
          : <Link href="/staff" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">Cancel</Link>}
        <Button type="submit" loading={s.busy}>{employee ? "Save changes" : "Create employee"}</Button>
      </div>
    </form>
  );
}
