"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Banknote, Check, Undo2, Wallet, X } from "lucide-react";
import { api } from "@/lib/api-client";
import { formatBDT } from "@/lib/money";
import { formatDate, todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { OverdrawReason } from "@/components/forms/overdraw-reason";

/**
 * Phase 5 Step 6d salary payment screens (docs/PHASE5_STEP6D_PLAN.md §5.1). Every action calls the salary API; the
 * server and the database decide. Buttons are only shown where the server says the action is possible for this user.
 */

export type AccountOpt = { id: string; name: string };
export type PayableLine = { id: string; code: string; name: string; unpaid: string; periodEnd: string; sheetNo: string; monthLabel: string };

/** Pay one sheet line, partly or fully (salary:POST). */
export function PayLineDialog({ line, accounts, label = "Pay", size = "sm" }: { line: PayableLine; accounts: AccountOpt[]; label?: string; size?: "sm" | "md" }) {
  const init = () => ({ moneyAccountId: accounts[0]?.id ?? "", amount: line.unpaid, date: todayISO() < line.periodEnd ? line.periodEnd : todayISO(), reference: "", note: "", overdrawReason: "" });
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(init);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(init()); s.reset(); };
  const fid = `sal-pay-${line.id}`;
  return (
    <>
      <Button size={size} variant="outline" onClick={() => setOpen(true)} disabled={!accounts.length} title={accounts.length ? undefined : "No active cash or bank account"}><Banknote className="h-4 w-4" />{label}</Button>
      <Dialog open={open} onClose={close} title={`Pay salary — ${line.name} (${line.code})`} footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={fid} type="submit" loading={s.busy}>Record payment</Button></>}>
        <form id={fid} noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api("/api/v1/salary-payments", { body: { sheetLineId: line.id, ...v, reference: v.reference || null, note: v.note || null, overdrawReason: v.overdrawReason || null }, idempotent: true }), close);
        }}>
          {s.error && <Alert tone="error" className="sm:col-span-2">{s.error}</Alert>}
          <div className="rounded-lg bg-zinc-50 p-3 text-sm text-zinc-700 sm:col-span-2">{line.sheetNo} · {line.monthLabel} · unpaid <span className="font-semibold">{formatBDT(line.unpaid)}</span></div>
          <Field label="Paid from" htmlFor={`${fid}-acc`} error={s.fieldErrors.moneyAccountId} required>
            <Select id={`${fid}-acc`} value={v.moneyAccountId} onChange={(e) => setV({ ...v, moneyAccountId: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
          </Field>
          <Field label="Amount (৳)" htmlFor={`${fid}-amt`} error={s.fieldErrors.amount} required hint={`At most ${formatBDT(line.unpaid)}`}><Input id={`${fid}-amt`} inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
          <Field label="Date" htmlFor={`${fid}-date`} error={s.fieldErrors.date} required hint={`From ${formatDate(line.periodEnd)} to today`}><Input id={`${fid}-date`} type="date" min={line.periodEnd} max={todayISO()} value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} /></Field>
          <Field label="Reference" htmlFor={`${fid}-ref`} error={s.fieldErrors.reference}><Input id={`${fid}-ref`} maxLength={100} value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
          <Field label="Note" htmlFor={`${fid}-note`} error={s.fieldErrors.note} className="sm:col-span-2"><Textarea id={`${fid}-note`} rows={2} maxLength={300} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
          <div className="sm:col-span-2"><OverdrawReason id={`${fid}-od`} details={s.details} value={v.overdrawReason} onChange={(r) => setV({ ...v, overdrawReason: r })} error={s.fieldErrors.overdrawReason} /></div>
          <p className="text-xs text-zinc-500 sm:col-span-2">Posts Dr Salaries Payable (Payroll) / Cr the account for this employee. Never more than the unpaid salary, and never your own salary. A payment is corrected only by a payment reversal.</p>
        </form>
      </Dialog>
    </>
  );
}

type Preview = { pay: { lineId: string; code: string; name: string; amount: string }[]; skipped: { lineId: string; code: string; name: string; message: string }[]; total: string };

/** Pay sheet (OD-9): each unpaid line its full unpaid amount, one account / date / reference, all or nothing. */
export function PaySheetDialog({ sheetId, sheetNo, periodEnd, accounts }: { sheetId: string; sheetNo: string; periodEnd: string; accounts: AccountOpt[] }) {
  const router = useRouter();
  const init = () => ({ moneyAccountId: accounts[0]?.id ?? "", date: todayISO() < periodEnd ? periodEnd : todayISO(), reference: "", overdrawReason: "" });
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(init);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const p = useSubmit();
  const s = useSubmit();
  const close = () => { setOpen(false); setV(init()); setPreview(null); setDone(null); p.reset(); s.reset(); };
  const start = () => { setOpen(true); void p.run(() => api<Preview>(`/api/v1/salary-sheets/${sheetId}/pay`), (r) => setPreview(r)); };
  const fid = `sal-paysheet-${sheetId}`;
  return (
    <>
      <Button onClick={start} disabled={!accounts.length}><Wallet className="h-4 w-4" />Pay sheet</Button>
      <Dialog open={open} onClose={close} size="lg" title={`Pay sheet ${sheetNo}`} footer={done ? <Button onClick={() => { close(); router.refresh(); }}>Close</Button> : <><Button variant="outline" onClick={close}>Cancel</Button><Button form={fid} type="submit" loading={s.busy} disabled={!preview || preview.pay.length === 0}>Pay {preview ? formatBDT(preview.total) : ""}</Button></>}>
        {done ? <Alert tone="success">{done}</Alert> : (
          <form id={fid} noValidate className="space-y-4" onSubmit={(e) => {
            e.preventDefault();
            void s.run(() => api<{ payments: unknown[]; total: string }>(`/api/v1/salary-sheets/${sheetId}/pay`, { body: { ...v, reference: v.reference || null, overdrawReason: v.overdrawReason || null }, idempotent: true }),
              (r) => setDone(`${r?.payments.length ?? 0} payment(s) recorded, ${formatBDT(r?.total ?? "0")} in total.`));
          }}>
            {(p.error || s.error) && <Alert tone="error">{s.error ?? p.error}</Alert>}
            {p.busy && <p className="text-sm text-zinc-500">Working out what is unpaid…</p>}
            {preview && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <p className="text-xs font-semibold uppercase text-zinc-500">Will be paid</p>
                  {preview.pay.length === 0 ? <p className="text-sm text-zinc-600">Nothing for you to pay.</p>
                    : <ul className="text-sm text-zinc-700">{preview.pay.map((x) => <li key={x.lineId} className="flex justify-between gap-2"><span>{x.name} ({x.code})</span><span className="font-medium">{formatBDT(x.amount)}</span></li>)}</ul>}
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase text-zinc-500">Skipped</p>
                  {preview.skipped.length === 0 ? <p className="text-sm text-zinc-600">None.</p>
                    : <ul className="text-sm text-zinc-700">{preview.skipped.map((x) => <li key={x.lineId}>{x.name} ({x.code}) — <span className="text-zinc-500">{x.message}</span></li>)}</ul>}
                </div>
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Paid from" htmlFor={`${fid}-acc`} error={s.fieldErrors.moneyAccountId} required>
                <Select id={`${fid}-acc`} value={v.moneyAccountId} onChange={(e) => setV({ ...v, moneyAccountId: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
              </Field>
              <Field label="Date" htmlFor={`${fid}-date`} error={s.fieldErrors.date} required><Input id={`${fid}-date`} type="date" min={periodEnd} max={todayISO()} value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} /></Field>
              <Field label="Reference" htmlFor={`${fid}-ref`} error={s.fieldErrors.reference}><Input id={`${fid}-ref`} maxLength={100} value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
            </div>
            <OverdrawReason id={`${fid}-od`} details={s.details} value={v.overdrawReason} onChange={(r) => setV({ ...v, overdrawReason: r })} error={s.fieldErrors.overdrawReason} />
            <p className="text-xs text-zinc-500">One payment per line for its full unpaid amount, all in one go: if any payment cannot be made, none is. Your own salary is skipped; another user pays it. For a partial amount, pay a single line.</p>
          </form>
        )}
      </Dialog>
    </>
  );
}

/** Reverse a payment (salary:APPROVE): direct at or below the approval threshold, a request above it. */
export function ReversePaymentDialog({ paymentId, paymentNo, amount, threshold, needsApproval }: { paymentId: string; paymentNo: string; amount: string; threshold: string; needsApproval: boolean }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const s = useSubmit();
  const close = () => { setOpen(false); setReason(""); setDone(null); s.reset(); };
  const label = needsApproval ? "Request reversal" : "Reverse payment";
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><Undo2 className="h-4 w-4" />{label}</Button>
      <Dialog open={open} onClose={close} size="sm" title={`${label}: ${paymentNo}`} footer={done ? <Button onClick={close}>Close</Button> : <><Button variant="outline" onClick={close}>Cancel</Button><Button form={`sal-prev-${paymentId}`} type="submit" variant="danger" loading={s.busy}>{label}</Button></>}>
        {done ? <Alert tone="success">{done}</Alert> : (
          <form id={`sal-prev-${paymentId}`} noValidate className="space-y-4" onSubmit={(e) => {
            e.preventDefault();
            void s.run(() => api<{ status: string; reversalNo?: string }>(`/api/v1/salary-payments/${paymentId}/reverse`, { body: { reason }, idempotent: true }),
              (r) => setDone(r?.status === "REVERSED" ? `Reversed by ${r.reversalNo}. The amount is unpaid again.` : "Sent for approval to Salary → Approvals. Another user with salary approval rights, who neither recorded this payment nor is paid by it, decides it."));
          }}>
            {s.error && <Alert tone="error">{s.error}</Alert>}
            <p className="text-sm text-zinc-600">
              A reversal document posts the mirror of this payment&apos;s journal ({formatBDT(amount)}). The payment stays on record and its amount becomes unpaid again; the salary sheet stays posted.
              {needsApproval ? ` The amount is above the approval threshold (${formatBDT(threshold)}), so an independent user must approve it.` : ` At or below the approval threshold (${formatBDT(threshold)}) it is reversed at once.`}
            </p>
            <Field label="Reason" htmlFor={`sal-prev-r-${paymentId}`} error={s.fieldErrors.reason} required><Textarea id={`sal-prev-r-${paymentId}`} rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          </form>
        )}
      </Dialog>
    </>
  );
}

/** Approve (= reverse) or reject a payment reversal request. */
export function PaymentReversalDecision({ approvalId }: { approvalId: string }) {
  const [mode, setMode] = useState<null | "APPROVED" | "REJECTED">(null);
  const [note, setNote] = useState("");
  const s = useSubmit();
  const close = () => { setMode(null); setNote(""); s.reset(); };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => setMode("APPROVED")}><Check className="h-4 w-4" />Approve reversal</Button>
        <Button size="sm" variant="outline" onClick={() => setMode("REJECTED")}><X className="h-4 w-4" />Reject</Button>
      </div>
      <Dialog open={mode !== null} onClose={close} size="sm" title={mode === "APPROVED" ? "Approve payment reversal?" : "Reject reversal request?"} footer={<>
        <Button variant="outline" onClick={close}>Cancel</Button>
        <Button variant={mode === "REJECTED" ? "danger" : "primary"} loading={s.busy} onClick={() => void s.run(() => api(`/api/v1/approvals/${approvalId}/decision`, { body: { decision: mode, note }, idempotent: true }), close)}>{mode === "APPROVED" ? "Approve reversal" : "Reject"}</Button>
      </>}>
        {s.error && <Alert tone="error" className="mb-3">{s.error}</Alert>}
        <p className="mb-3 text-sm text-zinc-600">{mode === "APPROVED" ? "You record the reversal at once: a reversal document posts the mirror of the payment's journal. If that fails, nothing is approved." : "The payment stays as it is; the requester is notified with your reason."}</p>
        <Field label={mode === "REJECTED" ? "Reason" : "Note (optional)"} htmlFor={`sal-pdn-${approvalId}`} error={s.fieldErrors.note} required={mode === "REJECTED"}>
          <Textarea id={`sal-pdn-${approvalId}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </Dialog>
    </>
  );
}
