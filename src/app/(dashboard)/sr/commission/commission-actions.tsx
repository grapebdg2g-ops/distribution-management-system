"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Calculator, CalendarX2, Plus, RefreshCw, Send, Wallet } from "lucide-react";
import { api } from "@/lib/api-client";
import { formatBDT } from "@/lib/money";
import { todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { OverdrawReason } from "@/components/forms/overdraw-reason";
import type { RepOpt } from "../sr-actions";

type Opt = { id: string; name: string };

/** The last month that has ended (Asia/Dhaka): statements are calculated only after the month ends (G4). */
export function lastEndedMonth(): string {
  const [y, m] = todayISO().split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** G4, G7: calculate a rep's statement for an ended month (sr:POST). Opens the new draft. */
export function CalculateDialog({ reps }: { reps: RepOpt[] }) {
  const router = useRouter();
  const initial = { repId: reps[0]?.id ?? "", month: lastEndedMonth() };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  return (
    <>
      <Button onClick={() => setOpen(true)}><Calculator className="h-4 w-4" />Calculate statement</Button>
      <Dialog open={open} onClose={close} size="sm" title="Calculate commission statement" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form="cms-calc" type="submit" loading={s.busy}>Calculate</Button></>}>
        <form id="cms-calc" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); void s.run(() => api<{ id: string }>("/api/v1/commission-statements", { body: v, idempotent: true }), (r) => { close(); router.push(`/sr/commission/${r?.id}`); }); }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <Field label="SR / DSR" htmlFor="cms-rep" error={s.fieldErrors.repId} required>
            <Select id="cms-rep" value={v.repId} onChange={(e) => setV({ ...v, repId: e.target.value })}>{reps.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.code}, {r.type})</option>)}</Select>
          </Field>
          <Field label="Month" htmlFor="cms-month" error={s.fieldErrors.month} required>
            <Input id="cms-month" type="month" max={lastEndedMonth()} value={v.month} onChange={(e) => setV({ ...v, month: e.target.value })} />
          </Field>
          <p className="text-xs text-zinc-500">Commission on goods value collected for this SR / DSR&apos;s invoices in the month (after discounts; VAT, delivery charge and round-off excluded), less collected value taken back by returns or reversed collections. Anything from an earlier month that no posted statement counted is added as a prior-period line. Only a month that has ended can be calculated, and a rep&apos;s statements go in month order.</p>
        </form>
      </Dialog>
    </>
  );
}

/** Recalculate a draft (sr:POST) and submit it for the independent approval (G7). */
export function StatementActions({ id, repId, month, amount }: { id: string; repId: string; month: string; amount: string }) {
  return (
    <>
      <ConfirmAction label="Recalculate" icon={<RefreshCw className="h-4 w-4" />} title="Recalculate statement" path="/api/v1/commission-statements" body={{ repId, month }} idempotent
        message="The statement is calculated again from everything posted so far for this month and earlier. Its lines are replaced; nothing is posted." />
      <ConfirmAction label="Submit for approval" variant="primary" icon={<Send className="h-4 w-4" />} title="Submit for approval" path={`/api/v1/commission-statements/${id}/submit`} body={{}} idempotent
        message={<>The statement ({formatBDT(amount)}) goes to SR &amp; DSR → Approvals. Another user with SR and accounting approval rights approves it, which posts it: Dr Commission Expense, Cr the rep&apos;s Commission Payable, dated the month&apos;s last day. You cannot approve your own submission.</>} />
    </>
  );
}

/** G6: a rule for one SR / DSR, or the default rate of a rep type (sr:EDIT). */
export function RuleDialog({ reps }: { reps: RepOpt[] }) {
  const initial = { target: "rep", repId: reps[0]?.id ?? "", repType: "SR", rate: "", effectiveFrom: todayISO(), effectiveTo: "", note: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const body = () => ({
    repId: v.target === "rep" ? v.repId : null, repType: v.target === "type" ? v.repType : null,
    rate: v.rate, effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo || null, note: v.note || null,
  });
  return (
    <>
      <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />Add rule</Button>
      <Dialog open={open} onClose={close} title="Add commission rule" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form="cmr-form" type="submit" loading={s.busy}>Save rule</Button></>}>
        <form id="cmr-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void s.run(() => api("/api/v1/commission-rules", { body: body(), idempotent: true }), close); }}>
          {s.error && <Alert tone="error" className="sm:col-span-2">{s.error}</Alert>}
          <Field label="Applies to" htmlFor="cmr-target" required>
            <Select id="cmr-target" value={v.target} onChange={(e) => setV({ ...v, target: e.target.value })}>
              <option value="rep">One SR / DSR</option>
              <option value="type">Default for a rep type</option>
            </Select>
          </Field>
          {v.target === "rep" ? (
            <Field label="SR / DSR" htmlFor="cmr-rep" error={s.fieldErrors.repId} required>
              <Select id="cmr-rep" value={v.repId} onChange={(e) => setV({ ...v, repId: e.target.value })}>{reps.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.code}, {r.type})</option>)}</Select>
            </Field>
          ) : (
            <Field label="Rep type" htmlFor="cmr-type" error={s.fieldErrors.repType ?? s.fieldErrors.repId} required>
              <Select id="cmr-type" value={v.repType} onChange={(e) => setV({ ...v, repType: e.target.value })}><option value="SR">SR</option><option value="DSR">DSR</option></Select>
            </Field>
          )}
          <Field label="Rate (%)" htmlFor="cmr-rate" error={s.fieldErrors.rate} required><Input id="cmr-rate" inputMode="decimal" value={v.rate} onChange={(e) => setV({ ...v, rate: e.target.value })} /></Field>
          <div />
          <Field label="Effective from" htmlFor="cmr-from" error={s.fieldErrors.effectiveFrom} required><DateInput id="cmr-from" value={v.effectiveFrom} onChange={(d) => setV({ ...v, effectiveFrom: d })} /></Field>
          <Field label="Effective to (optional)" htmlFor="cmr-to" error={s.fieldErrors.effectiveTo}><DateInput id="cmr-to" value={v.effectiveTo} onChange={(d) => setV({ ...v, effectiveTo: d })} /></Field>
          <Field label="Note" htmlFor="cmr-note" error={s.fieldErrors.note} className="sm:col-span-2"><Textarea id="cmr-note" rows={2} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
          <p className="text-xs text-zinc-500 sm:col-span-2">Commission basis: net collected sales. Rules for the same SR / DSR, or the same type&apos;s default, may not overlap. An SR / DSR&apos;s own rule wins over the default. Once a statement uses a rule it is never changed, only ended.</p>
        </form>
      </Dialog>
    </>
  );
}

/** G6: end a rule (set its last day), once; for a used rule not before the last date a statement used it for. */
export function EndRuleDialog({ id, minDate }: { id: string; minDate: string | null }) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(todayISO());
  const s = useSubmit();
  const close = () => { setOpen(false); s.reset(); };
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}><CalendarX2 className="h-4 w-4" />End</Button>
      <Dialog open={open} onClose={close} size="sm" title="End commission rule" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={`cme-${id}`} type="submit" loading={s.busy}>End rule</Button></>}>
        <form id={`cme-${id}`} noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); void s.run(() => api(`/api/v1/commission-rules/${id}`, { method: "PATCH", body: { effectiveTo: to }, idempotent: true }), close); }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <Field label="Last day of the rule" htmlFor={`cme-to-${id}`} error={s.fieldErrors.effectiveTo} required><DateInput id={`cme-to-${id}`} value={to} onChange={setTo} /></Field>
          <p className="text-xs text-zinc-500">{minDate ? `A statement used this rule up to ${minDate}, so it cannot end before that day. ` : ""}A used rule is ended only once; add a new rule for the days after it.</p>
        </form>
      </Dialog>
    </>
  );
}

/** G7: pay commission from a money account (sr:POST); never more than the rep's Commission Payable. */
export function PayCommissionDialog({ reps, accounts }: { reps: (RepOpt & { owed: string })[]; accounts: Opt[] }) {
  const router = useRouter();
  const initial = { date: todayISO(), repId: reps[0]?.id ?? "", moneyAccountId: accounts[0]?.id ?? "", amount: "", reference: "", note: "", overdrawReason: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const owed = reps.find((r) => r.id === v.repId)?.owed ?? "0";
  return (
    <>
      <Button onClick={() => setOpen(true)} disabled={!reps.length}><Wallet className="h-4 w-4" />Pay commission</Button>
      <Dialog open={open} onClose={close} title="Pay commission" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form="cmp-form" type="submit" loading={s.busy}>Post payment</Button></>}>
        <form id="cmp-form" noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void s.run(() => api("/api/v1/commission-payments", { body: { ...v, overdrawReason: v.overdrawReason || null }, idempotent: true }), () => { close(); router.refresh(); }); }}>
          {s.error && <Alert tone="error" className="sm:col-span-2">{s.error}</Alert>}
          <Field label="SR / DSR" htmlFor="cmp-rep" error={s.fieldErrors.repId} required>
            <Select id="cmp-rep" value={v.repId} onChange={(e) => setV({ ...v, repId: e.target.value })}>{reps.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.code}) · owed {formatBDT(r.owed)}</option>)}</Select>
          </Field>
          <Field label="Date" htmlFor="cmp-date" error={s.fieldErrors.date} required><DateInput id="cmp-date" max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
          <Field label="Paid from" htmlFor="cmp-acc" error={s.fieldErrors.moneyAccountId} required>
            <Select id="cmp-acc" value={v.moneyAccountId} onChange={(e) => setV({ ...v, moneyAccountId: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
          </Field>
          <Field label="Amount (৳)" htmlFor="cmp-amt" error={s.fieldErrors.amount} required hint={`Owed: ${formatBDT(owed)}`}><Input id="cmp-amt" inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
          <Field label="Reference" htmlFor="cmp-ref" error={s.fieldErrors.reference}><Input id="cmp-ref" value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
          <Field label="Note" htmlFor="cmp-note" error={s.fieldErrors.note}><Input id="cmp-note" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
          <div className="sm:col-span-2"><OverdrawReason id="cmp-od" details={s.details} value={v.overdrawReason} onChange={(r) => setV({ ...v, overdrawReason: r })} error={s.fieldErrors.overdrawReason} /></div>
          <p className="text-xs text-zinc-500 sm:col-span-2">Dr the rep&apos;s Commission Payable, Cr the account paid from. Part payments are allowed; the total can never be more than the commission owed.</p>
        </form>
      </Dialog>
    </>
  );
}
