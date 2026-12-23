"use client";
import { useEffect, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { DateInput } from "@/components/ui/date-input";

type V = { name: string; type: string; mobile: string; status: string; areaId: string; supervisorId: string; exitDate: string };
const empty: V = { name: "", type: "SR", mobile: "", status: "ACTIVE", areaId: "", supervisorId: "", exitDate: "" };
type Opt = { id: string; name: string; status?: string; code?: string; type?: string };

/**
 * SR/DSR record: name, type, mobile, status (Phase 3, decision Q2) with the Phase 5 profile (M1): managed area and,
 * for a DSR, its supervising SR (P5-Q2, one level). Deactivation is refused while the rep has customers, active DSRs
 * or an open SR Receivable / commission balance. Phase 5 Step 6b (P2): making a rep inactive asks for the
 * employee's exit date.
 */
export function RepDialog({ rep }: { rep?: V & { id: string; code: string } }) {
  const initial = rep ?? empty;
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<V>(initial);
  const [areas, setAreas] = useState<Opt[] | null>(null);
  const [srs, setSrs] = useState<Opt[] | null>(null);
  useEffect(() => {
    if (!open || areas) return;
    api<Opt[]>(`/api/v1/areas/options${initial.areaId ? `?keep=${encodeURIComponent(initial.areaId)}` : ""}`).then(setAreas).catch(() => setAreas([]));
    api<Opt[]>("/api/v1/sr/options").then((r) => setSrs(r.filter((x) => x.type === "SR" && x.id !== rep?.id))).catch(() => setSrs([]));
  }, [open, areas, initial.areaId, rep?.id]);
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
          void s.run(() => api(rep ? `/api/v1/sr/${rep.id}` : "/api/v1/sr", { method: rep ? "PATCH" : "POST", body: { ...v, areaId: v.areaId || null, supervisorId: v.type === "DSR" ? v.supervisorId || null : null, exitDate: v.exitDate || null } }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <Field label="Name" htmlFor={`${id}-n`} error={s.fieldErrors.name} required><Input id={`${id}-n`} value={v.name} onChange={set("name")} /></Field>
          <Field label="Type" htmlFor={`${id}-t`} error={s.fieldErrors.type} required>
            <Select id={`${id}-t`} value={v.type} onChange={set("type")}><option value="SR">SR — Sales Representative</option><option value="DSR">DSR — Delivery Sales Representative</option></Select>
          </Field>
          <Field label="Mobile" htmlFor={`${id}-m`} error={s.fieldErrors.mobile} required hint="e.g. 01712345678"><Input id={`${id}-m`} inputMode="tel" value={v.mobile} onChange={set("mobile")} /></Field>
          <Field label="Area" htmlFor={`${id}-a`} error={s.fieldErrors.areaId}>
            <Select id={`${id}-a`} value={v.areaId} onChange={set("areaId")}>
              <option value="">— No area —</option>
              {(areas ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}{a.status === "INACTIVE" ? " (inactive)" : ""}</option>)}
            </Select>
          </Field>
          {v.type === "DSR" && <Field label="Supervisor (SR)" htmlFor={`${id}-sup`} error={s.fieldErrors.supervisorId} hint="A DSR works under one active SR; an SR has no supervisor.">
            <Select id={`${id}-sup`} value={v.supervisorId} onChange={set("supervisorId")}>
              <option value="">— None —</option>
              {(srs ?? []).map((r) => <option key={r.id} value={r.id}>{r.name} ({r.code})</option>)}
              {v.supervisorId && srs && !srs.some((r) => r.id === v.supervisorId) && <option value={v.supervisorId}>Current supervisor</option>}
            </Select>
          </Field>}
          <Field label="Status" htmlFor={`${id}-s`} hint="An inactive SR/DSR cannot be assigned to customers. Deactivation needs no assigned customers, no active DSRs and no open SR receivable or commission.">
            <Select id={`${id}-s`} value={v.status} onChange={set("status")}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></Select>
          </Field>
          {(v.status === "INACTIVE" || v.exitDate) && <Field label="Exit date" htmlFor={`${id}-x`} error={s.fieldErrors.exitDate} required={v.status === "INACTIVE"}
            hint="The employee's last working day. Required to make an SR/DSR inactive.">
            <DateInput id={`${id}-x`} value={v.exitDate} onChange={(x) => setV({ ...v, exitDate: x })} aria-invalid={!!s.fieldErrors.exitDate} />
          </Field>}
        </form>
      </Dialog>
    </>
  );
}
