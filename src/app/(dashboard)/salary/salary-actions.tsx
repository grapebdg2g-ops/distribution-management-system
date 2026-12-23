"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, FilePlus2, Pencil, Plus, RefreshCw, Send, Trash2, Undo2, X } from "lucide-react";
import { api } from "@/lib/api-client";
import { formatBDT } from "@/lib/money";
import { todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { ConfirmAction } from "@/components/forms/confirm-action";

/**
 * Phase 5 Step 6c salary screens (docs/PHASE5_STEP6C_PLAN.md §5.3). Every action calls the salary API; the server and
 * the database decide. Buttons are only shown where the server says the action is possible for this user.
 */

type Comp = { name: string; type: "ALLOWANCE" | "DEDUCTION"; amount: string; note: string; adjustsSheetId?: string };
const blank = (): Comp => ({ name: "", type: "ALLOWANCE", amount: "", note: "", adjustsSheetId: "" });

/** The current month (Asia/Dhaka) as YYYY-MM: a sheet is generated during or after its month (S3). */
export function currentMonth(): string {
  return todayISO().slice(0, 7);
}

function ComponentRows({ rows, setRows, errors, prefix, adjustable }: {
  rows: Comp[]; setRows: (r: Comp[]) => void; errors: Record<string, string[]>; prefix: string; adjustable?: { id: string; sheetNo: string; monthLabel: string }[];
}) {
  const set = (i: number, p: Partial<Comp>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div className="space-y-2">
      {rows.length === 0 && <p className="text-xs text-zinc-500">No components.</p>}
      {rows.map((r, i) => (
        <div key={i} className="grid gap-2 rounded-lg border border-zinc-200 p-2 sm:grid-cols-12">
          <Field label="Name" htmlFor={`${prefix}-n-${i}`} error={errors[`components.${i}.name`]} className="sm:col-span-4"><Input id={`${prefix}-n-${i}`} maxLength={80} value={r.name} onChange={(e) => set(i, { name: e.target.value })} /></Field>
          <Field label="Type" htmlFor={`${prefix}-t-${i}`} error={errors[`components.${i}.type`]} className="sm:col-span-3">
            <Select id={`${prefix}-t-${i}`} value={r.type} onChange={(e) => set(i, { type: e.target.value as Comp["type"] })}><option value="ALLOWANCE">Allowance</option><option value="DEDUCTION">Deduction</option></Select>
          </Field>
          <Field label="Amount (৳)" htmlFor={`${prefix}-a-${i}`} error={errors[`components.${i}.amount`]} className="sm:col-span-3"><Input id={`${prefix}-a-${i}`} inputMode="decimal" value={r.amount} onChange={(e) => set(i, { amount: e.target.value })} /></Field>
          <div className="flex items-end sm:col-span-2"><Button type="button" size="sm" variant="outline" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove component"><Trash2 className="h-4 w-4" />Remove</Button></div>
          {adjustable && (
            <Field label="Corrects an earlier sheet (optional)" htmlFor={`${prefix}-s-${i}`} error={errors[`components.${i}.adjustsSheetId`]} className="sm:col-span-5">
              <Select id={`${prefix}-s-${i}`} value={r.adjustsSheetId ?? ""} onChange={(e) => set(i, { adjustsSheetId: e.target.value })}>
                <option value="">— none —</option>
                {adjustable.map((s) => <option key={s.id} value={s.id}>{s.sheetNo} · {s.monthLabel}</option>)}
              </Select>
            </Field>
          )}
          <Field label="Note" htmlFor={`${prefix}-o-${i}`} error={errors[`components.${i}.note`]} className={adjustable ? "sm:col-span-7" : "sm:col-span-12"}><Input id={`${prefix}-o-${i}`} maxLength={300} value={r.note} onChange={(e) => set(i, { note: e.target.value })} /></Field>
        </div>
      ))}
      {rows.length < 30 && <Button type="button" size="sm" variant="outline" onClick={() => setRows([...rows, blank()])}><Plus className="h-4 w-4" />Add component</Button>}
      {errors.components && <p className="text-xs text-red-600">{errors.components.join(" ")}</p>}
    </div>
  );
}

const toBody = (rows: Comp[], adjust: boolean) =>
  rows.map((r) => ({ name: r.name, type: r.type, amount: r.amount, note: r.note || null, ...(adjust ? { adjustsSheetId: r.adjustsSheetId || null } : {}) }));

/** Generate the draft sheet for a month (salary:CREATE). Opens the new sheet. */
export function GenerateSheetDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(currentMonth());
  const s = useSubmit();
  const close = () => { setOpen(false); setMonth(currentMonth()); s.reset(); };
  return (
    <>
      <Button onClick={() => setOpen(true)}><FilePlus2 className="h-4 w-4" />Generate sheet</Button>
      <Dialog open={open} onClose={close} size="sm" title="Generate salary sheet" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form="sal-gen" type="submit" loading={s.busy}>Generate</Button></>}>
        <form id="sal-gen" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); void s.run(() => api<{ id: string }>("/api/v1/salary-sheets", { body: { month }, idempotent: true }), (r) => { close(); router.push(`/salary/${r?.id}`); }); }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <Field label="Month" htmlFor="sal-gen-month" error={s.fieldErrors.month} required><Input id="sal-gen-month" type="month" max={currentMonth()} value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
          <p className="text-xs text-zinc-500">One line for each employee who worked in the month (by join and exit date) and has a salary structure in force, with its gross pay and recurring allowances and deductions. Employees without a structure are listed on the sheet as not included. Nothing is posted until another user approves the sheet after the month ends.</p>
        </form>
      </Dialog>
    </>
  );
}

/** Edit one draft line's one-time allowances and deductions (salary:CREATE). */
export function LineEditDialog({ sheetId, calculatedAt, line, adjustable }: {
  sheetId: string; calculatedAt: string; adjustable: { id: string; sheetNo: string; monthLabel: string }[];
  line: { id: string; code: string; name: string; gross: string; note: string | null; components: { name: string; type: string; amount: string; note: string | null; recurring: boolean; adjustsSheetId: string | null }[] };
}) {
  const initial = (): Comp[] => line.components.filter((c) => !c.recurring).map((c) => ({ name: c.name, type: c.type as Comp["type"], amount: c.amount, note: c.note ?? "", adjustsSheetId: c.adjustsSheetId ?? "" }));
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Comp[]>(initial);
  const [note, setNote] = useState(line.note ?? "");
  const s = useSubmit();
  const close = () => { setOpen(false); setRows(initial()); setNote(line.note ?? ""); s.reset(); };
  const recurring = line.components.filter((c) => c.recurring);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}><Pencil className="h-4 w-4" />Edit</Button>
      <Dialog open={open} onClose={close} size="lg" title={`Edit ${line.name} (${line.code})`} footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={`sal-line-${line.id}`} type="submit" loading={s.busy}>Save line</Button></>}>
        <form id={`sal-line-${line.id}`} noValidate className="space-y-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(`/api/v1/salary-sheets/${sheetId}/lines/${line.id}`, { method: "PATCH", body: { components: toBody(rows, true), note: note || null, expectedCalculatedAt: calculatedAt }, idempotent: true }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <div className="rounded-lg bg-zinc-50 p-3 text-sm text-zinc-700">
            Gross {formatBDT(line.gross)}{recurring.length > 0 && <> · from the structure: {recurring.map((c) => `${c.name} ${c.type === "DEDUCTION" ? "−" : "+"}${formatBDT(c.amount)}`).join(", ")}</>}
          </div>
          <p className="text-sm font-medium text-zinc-800">One-time allowances and deductions for this month</p>
          <ComponentRows rows={rows} setRows={setRows} errors={s.fieldErrors} prefix={`sl-${line.id}`} adjustable={adjustable} />
          <Field label="Line note" htmlFor={`sl-note-${line.id}`} error={s.fieldErrors.note}><Textarea id={`sl-note-${line.id}`} rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <p className="text-xs text-zinc-500">Recurring components come from the salary structure and change only there. The net pay cannot be negative. A correction of an earlier month names that month&apos;s posted sheet. Editing makes you one of this sheet&apos;s makers, so you cannot approve it.</p>
        </form>
      </Dialog>
    </>
  );
}

type Diff = { added: { code: string; name: string }[]; removed: { code: string; name: string; oneTimeComponents: number }[]; changed: { code: string; name: string }[]; negative: string[] };

/** Recalculate a draft: preview the differences, then apply (salary:CREATE). */
export function RecalculateDialog({ sheetId }: { sheetId: string }) {
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<Diff | null>(null);
  const preview = useSubmit();
  const apply = useSubmit();
  const close = () => { setOpen(false); setDiff(null); preview.reset(); apply.reset(); };
  const start = () => { setOpen(true); void preview.run(() => api<Diff>(`/api/v1/salary-sheets/${sheetId}/recalculate`, { body: { confirm: false }, idempotent: true }), (r) => setDiff(r)); };
  const none = diff && diff.added.length + diff.removed.length + diff.changed.length === 0;
  const list = (t: string, xs: { code: string; name: string }[]) => xs.length > 0 && <div><p className="text-xs font-semibold uppercase text-zinc-500">{t}</p><ul className="ml-4 list-disc text-sm text-zinc-700">{xs.map((x) => <li key={x.code}>{x.name} ({x.code})</li>)}</ul></div>;
  return (
    <>
      <Button variant="outline" onClick={start}><RefreshCw className="h-4 w-4" />Recalculate</Button>
      <Dialog open={open} onClose={close} title="Recalculate salary sheet" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button loading={apply.busy} disabled={!diff || diff.negative.length > 0} onClick={() => void apply.run(() => api(`/api/v1/salary-sheets/${sheetId}/recalculate`, { body: { confirm: true }, idempotent: true }), close)}>Recalculate</Button></>}>
        <div className="space-y-3">
          {(preview.error || apply.error) && <Alert tone="error">{apply.error ?? preview.error}</Alert>}
          {preview.busy && <p className="text-sm text-zinc-500">Comparing with the salary structures and employee dates…</p>}
          {none && <p className="text-sm text-zinc-700">Nothing has changed since the sheet was calculated.</p>}
          {diff && list("Will be added", diff.added)}
          {diff && list("Will be updated (gross or recurring components)", diff.changed)}
          {diff && diff.removed.length > 0 && <div><p className="text-xs font-semibold uppercase text-zinc-500">Will be removed (no longer eligible or no structure)</p><ul className="ml-4 list-disc text-sm text-zinc-700">{diff.removed.map((x) => <li key={x.code}>{x.name} ({x.code}){x.oneTimeComponents > 0 && ` — ${x.oneTimeComponents} one-time component(s) will be lost`}</li>)}</ul></div>}
          {diff && diff.negative.length > 0 && <Alert tone="error">The net pay would be negative for {diff.negative.join(", ")}. Change their one-time components first.</Alert>}
          <p className="text-xs text-zinc-500">One-time components on kept lines stay. Recalculating makes you one of this sheet&apos;s makers, so you cannot approve it.</p>
        </div>
      </Dialog>
    </>
  );
}

/** Submit a draft for the independent approval (salary:CREATE). */
export function SubmitSheetButton({ sheetId, total, monthLabel }: { sheetId: string; total: string; monthLabel: string }) {
  return (
    <ConfirmAction label="Submit for approval" variant="primary" icon={<Send className="h-4 w-4" />} title="Submit salary sheet" path={`/api/v1/salary-sheets/${sheetId}/submit`} body={{}} idempotent
      message={<>The sheet for {monthLabel} (net {formatBDT(total)}) goes to Salary → Approvals. Another user with salary and approval rights, who did not create, edit or submit it and whose own salary is not on it, approves it after the month ends. Approving posts it: Dr Salaries Expense, Cr Salaries Payable for each employee, dated the month&apos;s last day.</>} />
  );
}

/**
 * Approve (= post) or reject a submitted sheet through its approval request. `approveBlock` is the server's reason
 * this user may not approve now; a maker or own-line user sees no Approve button, an open month sees it disabled.
 */
export function SheetDecision({ approvalId, approveHidden, approveDisabledReason, reversal = false }: { approvalId: string; approveHidden: boolean; approveDisabledReason: string | null; reversal?: boolean }) {
  const approveLabel = reversal ? "Approve reversal" : "Approve and post";
  const [mode, setMode] = useState<null | "APPROVED" | "REJECTED">(null);
  const [note, setNote] = useState("");
  const s = useSubmit();
  const close = () => { setMode(null); setNote(""); s.reset(); };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {!approveHidden && <Button size="sm" disabled={!!approveDisabledReason} title={approveDisabledReason ?? undefined} onClick={() => setMode("APPROVED")}><Check className="h-4 w-4" />{approveLabel}</Button>}
        <Button size="sm" variant="outline" onClick={() => setMode("REJECTED")}><X className="h-4 w-4" />Reject</Button>
      </div>
      <Dialog open={mode !== null} onClose={close} size="sm" title={mode === "APPROVED" ? `${approveLabel}?` : reversal ? "Reject reversal request?" : "Reject salary sheet?"} footer={<>
        <Button variant="outline" onClick={close}>Cancel</Button>
        <Button variant={mode === "REJECTED" ? "danger" : "primary"} loading={s.busy} onClick={() => void s.run(() => api(`/api/v1/approvals/${approvalId}/decision`, { body: { decision: mode, note }, idempotent: true }), close)}>{mode === "APPROVED" ? approveLabel : "Reject"}</Button>
      </>}>
        {s.error && <Alert tone="error" className="mb-3">{s.error}</Alert>}
        <p className="mb-3 text-sm text-zinc-600">{reversal
          ? (mode === "APPROVED" ? "The sheet is reversed at once: a reversal document posts the mirror of its journal. If that fails, nothing is approved." : "The sheet stays posted; the requester is notified with your reason.")
          : mode === "APPROVED"
          ? "The sheet is posted at once: Dr Salaries Expense, Cr Salaries Payable for each employee with pay, dated the month's last day. If posting fails, nothing is approved."
          : "The sheet goes back to draft for correction; the submitter is notified with your reason."}</p>
        <Field label={mode === "REJECTED" ? "Reason" : "Note (optional)"} htmlFor={`sal-dn-${approvalId}`} error={s.fieldErrors.note} required={mode === "REJECTED"}>
          <Textarea id={`sal-dn-${approvalId}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </Dialog>
    </>
  );
}

/** Reverse a posted sheet (salary:APPROVE): direct at or below the approval threshold, a request above it. */
export function ReverseSheetDialog({ sheetId, sheetNo, total, threshold, needsApproval }: { sheetId: string; sheetNo: string; total: string; threshold: string; needsApproval: boolean }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const s = useSubmit();
  const close = () => { setOpen(false); setReason(""); setDone(null); s.reset(); };
  const label = needsApproval ? "Request reversal" : "Reverse sheet";
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><Undo2 className="h-4 w-4" />{label}</Button>
      <Dialog open={open} onClose={close} size="sm" title={`${label}: ${sheetNo}`} footer={done ? <Button onClick={close}>Close</Button> : <><Button variant="outline" onClick={close}>Cancel</Button><Button form={`sal-rev-${sheetId}`} type="submit" variant="danger" loading={s.busy}>{label}</Button></>}>
        {done ? <Alert tone="success">{done}</Alert> : (
          <form id={`sal-rev-${sheetId}`} noValidate className="space-y-4" onSubmit={(e) => {
            e.preventDefault();
            void s.run(() => api<{ status: string; reversalNo?: string }>(`/api/v1/salary-sheets/${sheetId}/reverse`, { body: { reason }, idempotent: true }), (r) => setDone(r?.status === "REVERSED" ? `Reversed by ${r.reversalNo}. A new sheet can now be generated for the month.` : "Sent for approval to Salary → Approvals. Another user with salary approval rights decides it."));
          }}>
            {s.error && <Alert tone="error">{s.error}</Alert>}
            <p className="text-sm text-zinc-600">
              A reversal document posts the mirror of this sheet&apos;s journal ({formatBDT(total)}). The sheet and its journal stay unchanged and the sheet is marked reversed.
              {needsApproval ? ` The total is above the approval threshold (${formatBDT(threshold)}), so another user with salary approval rights must approve the reversal.` : ` At or below the approval threshold (${formatBDT(threshold)}) it is reversed at once.`}
              {" "}A sheet that has had any payment cannot be reversed.
            </p>
            <Field label="Reason" htmlFor={`sal-rev-r-${sheetId}`} error={s.fieldErrors.reason} required><Textarea id={`sal-rev-r-${sheetId}`} rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          </form>
        )}
      </Dialog>
    </>
  );
}

export type EmployeeOpt = { id: string; code: string; name: string; status: string; needsExitDate: boolean };
export type StructureValue = { id: string; employeeId: string; effectiveFrom: string; gross: string; note: string | null; components: { name: string; type: string; amount: string; note: string | null }[] };

/** New structure, or correction of an unlocked one (salary:CREATE). Q2: an inactive employee needs an exit date first. */
export function StructureDialog({ employees, structure, employeeId }: { employees: EmployeeOpt[]; structure?: StructureValue; employeeId?: string }) {
  const initial = () => ({
    employeeId: structure?.employeeId ?? employeeId ?? employees.find((e) => !e.needsExitDate)?.id ?? "",
    month: (structure?.effectiveFrom ?? `${currentMonth()}-01`).slice(0, 7),
    gross: structure?.gross ?? "", note: structure?.note ?? "",
  });
  const initialRows = (): Comp[] => (structure?.components ?? []).map((c) => ({ name: c.name, type: c.type as Comp["type"], amount: c.amount, note: c.note ?? "" }));
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const [rows, setRows] = useState<Comp[]>(initialRows);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial()); setRows(initialRows()); s.reset(); };
  const emp = employees.find((e) => e.id === v.employeeId);
  const fid = structure ? `sal-st-${structure.id}` : "sal-st-new";
  const body = () => ({ ...(structure ? {} : { employeeId: v.employeeId }), effectiveFrom: v.month ? `${v.month}-01` : "", gross: v.gross, note: v.note || null, components: toBody(rows, false) });
  return (
    <>
      {structure ? <Button size="sm" variant="outline" onClick={() => setOpen(true)}><Pencil className="h-4 w-4" />Correct</Button> : <Button onClick={() => setOpen(true)} disabled={!employees.length}><Plus className="h-4 w-4" />New structure</Button>}
      <Dialog open={open} onClose={close} size="lg" title={structure ? "Correct salary structure" : "New salary structure"} footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={fid} type="submit" loading={s.busy} disabled={!structure && !!emp?.needsExitDate}>Save structure</Button></>}>
        <form id={fid} noValidate className="space-y-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(structure ? `/api/v1/salary-structures/${structure.id}` : "/api/v1/salary-structures", { method: structure ? "PATCH" : "POST", body: body(), idempotent: true }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Employee" htmlFor={`${fid}-emp`} error={s.fieldErrors.employeeId} required className="sm:col-span-3">
              <Select id={`${fid}-emp`} value={v.employeeId} disabled={!!structure || !!employeeId} onChange={(e) => setV({ ...v, employeeId: e.target.value })}>
                {employees.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code}){e.status === "INACTIVE" ? " — inactive" : ""}</option>)}
              </Select>
            </Field>
            {!structure && emp?.needsExitDate && <Alert tone="warning" className="sm:col-span-3">Enter this employee&apos;s exit date on the profile first.</Alert>}
            <Field label="Effective from (month)" htmlFor={`${fid}-m`} error={s.fieldErrors.effectiveFrom} required><Input id={`${fid}-m`} type="month" value={v.month} onChange={(e) => setV({ ...v, month: e.target.value })} /></Field>
            <Field label="Gross salary (৳)" htmlFor={`${fid}-g`} error={s.fieldErrors.gross} required><Input id={`${fid}-g`} inputMode="decimal" value={v.gross} onChange={(e) => setV({ ...v, gross: e.target.value })} /></Field>
            <Field label="Note" htmlFor={`${fid}-note`} error={s.fieldErrors.note}><Input id={`${fid}-note`} maxLength={300} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
          </div>
          <p className="text-sm font-medium text-zinc-800">Recurring allowances and deductions</p>
          <ComponentRows rows={rows} setRows={setRows} errors={s.fieldErrors} prefix={fid} />
          <p className="text-xs text-zinc-500">A structure applies from the first day of its month until the employee&apos;s next structure. One structure per employee per month. Once a submitted or posted sheet uses it, it is locked; add a new structure from a later month instead.</p>
        </form>
      </Dialog>
    </>
  );
}
