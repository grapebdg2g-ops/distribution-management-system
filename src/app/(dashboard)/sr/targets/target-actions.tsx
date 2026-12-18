"use client";
import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Pencil, Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { formatBDT } from "@/lib/money";
import { monthLabel } from "@/lib/target-calc";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

/** Month bound to ?month= (YYYY-MM). */
export function MonthFilter({ value }: { value: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  return (
    <label className="flex items-center gap-2 text-sm text-zinc-600">
      Month
      <Input aria-label="Month" type="month" value={value} className="w-44"
        onChange={(e) => {
          const next = new URLSearchParams(sp.toString());
          if (e.target.value) next.set("month", e.target.value); else next.delete("month");
          router.replace(`${pathname}?${next}`);
        }} />
    </label>
  );
}

type Rep = { id: string; code: string; name: string; type: string };

/** T3, T5, T6, T8: set a new monthly target for an active SR / DSR in an unfrozen month (sr:EDIT). */
export function SetTargetDialog({ rep, month }: { rep: Rep; month: string }) {
  const initial = { salesTarget: "", collectionTarget: "", note: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const id = `tgt-new-${rep.id}`;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} aria-label={`Set target for ${rep.name}`}><Plus className="h-4 w-4" />Set</Button>
      <Dialog open={open} onClose={close} size="sm" title={`Set target — ${rep.name} (${rep.code}), ${monthLabel(month)}`}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={id} type="submit" loading={s.busy}>Save target</Button></>}>
        <form id={id} noValidate className="space-y-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api("/api/v1/targets", { body: { repId: rep.id, month, salesTarget: v.salesTarget, collectionTarget: v.collectionTarget, note: v.note || null }, idempotent: true }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <TargetFields v={v} setV={setV} errors={s.fieldErrors} prefix={id} />
        </form>
      </Dialog>
    </>
  );
}

/** T4, T5, U4: change an unfrozen target's amounts or note (sr:EDIT). Refused when someone else changed it meanwhile. */
export function EditTargetDialog({ target, rep, month }: { target: { id: string; version: string; salesTarget: string; collectionTarget: string; note: string | null }; rep: Rep; month: string }) {
  const initial = { salesTarget: target.salesTarget, collectionTarget: target.collectionTarget, note: target.note ?? "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const id = `tgt-edit-${target.id}`;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => { setV(initial); setOpen(true); }} aria-label={`Edit target for ${rep.name}`}><Pencil className="h-4 w-4" />Edit</Button>
      <Dialog open={open} onClose={close} size="sm" title={`Edit target — ${rep.name} (${rep.code}), ${monthLabel(month)}`}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={id} type="submit" loading={s.busy}>Save changes</Button></>}>
        <form id={id} noValidate className="space-y-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(`/api/v1/targets/${target.id}`, { method: "PATCH", body: { salesTarget: v.salesTarget, collectionTarget: v.collectionTarget, note: v.note || null, expectedUpdatedAt: target.version }, idempotent: true }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <p className="text-xs text-zinc-500">Now: sales {formatBDT(target.salesTarget)}, collection {formatBDT(target.collectionTarget)}. A target is never deleted: set it to zero instead.</p>
          <TargetFields v={v} setV={setV} errors={s.fieldErrors} prefix={id} />
        </form>
      </Dialog>
    </>
  );
}

type V = { salesTarget: string; collectionTarget: string; note: string };

function TargetFields({ v, setV, errors, prefix }: { v: V; setV: (v: V) => void; errors: Record<string, string[]>; prefix: string }) {
  return (
    <>
      <Field label="Sales target (৳)" htmlFor={`${prefix}-s`} error={errors.salesTarget} required>
        <Input id={`${prefix}-s`} inputMode="decimal" value={v.salesTarget} onChange={(e) => setV({ ...v, salesTarget: e.target.value })} />
      </Field>
      <Field label="Collection target (৳)" htmlFor={`${prefix}-c`} error={errors.collectionTarget} required>
        <Input id={`${prefix}-c`} inputMode="decimal" value={v.collectionTarget} onChange={(e) => setV({ ...v, collectionTarget: e.target.value })} />
      </Field>
      <Field label="Note" htmlFor={`${prefix}-n`} error={errors.note}>
        <Textarea id={`${prefix}-n`} rows={2} maxLength={300} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />
      </Field>
      <p className="text-xs text-zinc-500">Sales achievement: goods value after discounts of this SR / DSR&apos;s invoices dated in the month, less returns and invoice reversals dated in the month (VAT, delivery charge and round-off excluded). Collection achievement: collections allocated in the month to this SR / DSR&apos;s invoices, whoever collected, less collection reversals dated in the month. The target is frozen once this month&apos;s commission statement is posted.</p>
    </>
  );
}
