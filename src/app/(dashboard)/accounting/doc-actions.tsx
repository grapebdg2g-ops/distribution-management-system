"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil, Plus, Undo2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { DateInput } from "@/components/ui/date-input";
import { useSubmit } from "@/components/forms/use-submit";
import { OverdrawReason } from "@/components/forms/overdraw-reason";
import { todayISO } from "@/lib/dates";

type Opt = { id: string; name: string };

/**
 * Reverse a Phase 4 accounting document (D7, D8). No date to choose: the reversal takes the original
 * date while that period is open, otherwise today. Above the approval threshold it becomes a request.
 */
export function AccountingReverseDialog({ path, what, needsApproval, threshold }: { path: string; what: string; needsApproval: boolean; threshold: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [overdraw, setOverdraw] = useState("");
  const s = useSubmit();
  const close = () => { setOpen(false); setReason(""); setOverdraw(""); s.reset(); };
  const id = `rev-${path}`;
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><Undo2 className="h-4 w-4" />{needsApproval ? "Request reversal" : "Reverse"}</Button>
      <Dialog open={open} onClose={close} size="sm" title={`Reverse ${what}`}
        // On success the page refreshes: the document shows REVERSED, or a "reversal waiting for approval" notice.
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button variant="danger" form={id} type="submit" loading={s.busy}>{needsApproval ? "Send for approval" : "Reverse"}</Button></>}>
        <form id={id} noValidate className="space-y-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(path, { body: { reason, overdraw: overdraw ? { reason: overdraw } : null }, idempotent: true }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <p className="text-sm text-zinc-600">
            An equal and opposite entry is posted. It is dated on the original date if that period is still open, otherwise today. The original stays on record.
          </p>
          {needsApproval && <Alert tone="warning">The amount is above ৳ {threshold}, so another user with accounting approval rights must approve this reversal.</Alert>}
          <OverdrawReason id={`${id}-o`} details={s.details} value={overdraw} onChange={setOverdraw} />
          <Field label="Reason" htmlFor={`${id}-r`} error={s.fieldErrors.reason} required>
            <Textarea id={`${id}-r`} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </form>
      </Dialog>
    </>
  );
}

/** Record an expense or other income. It posts when saved (D5). */
export function ExpenseIncomeDialog({ kind, categories, accounts }: { kind: "EXPENSE" | "INCOME"; categories: Opt[]; accounts: Opt[] }) {
  const isExp = kind === "EXPENSE";
  const initial = { date: todayISO(), categoryId: "", moneyAccountId: accounts[0]?.id ?? "", amount: "", reference: "", description: "", overdraw: "" };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const router = useRouter();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  const id = `ei-${kind}`;
  return (
    <>
      <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{isExp ? "New expense" : "New income"}</Button>
      <Dialog open={open} onClose={close} title={isExp ? "New expense" : "New other income"}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={id} type="submit" loading={s.busy}>Save and post</Button></>}>
        <form id={id} noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => {
          e.preventDefault();
          const body = { ...v, overdraw: v.overdraw ? { reason: v.overdraw } : null };
          void s.run(() => api<{ id: string }>(isExp ? "/api/v1/expenses" : "/api/v1/incomes", { body, idempotent: true }), (r) => {
            close(); router.push(`/accounting/${isExp ? "expenses" : "income"}/${r.id}`);
          });
        }}>
          {s.error && <Alert tone="error" className="sm:col-span-2">{s.error}</Alert>}
          <OverdrawReason id={`${id}-o`} className="sm:col-span-2" details={s.details} value={v.overdraw} onChange={(r) => setV({ ...v, overdraw: r })} />
          <Field label="Date" htmlFor={`${id}-d`} error={s.fieldErrors.date} required><DateInput id={`${id}-d`} max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
          <Field label="Amount (৳)" htmlFor={`${id}-a`} error={s.fieldErrors.amount} required><Input id={`${id}-a`} inputMode="decimal" value={v.amount} onChange={set("amount")} /></Field>
          <Field label="Category" htmlFor={`${id}-c`} error={s.fieldErrors.categoryId} required>
            <Select id={`${id}-c`} value={v.categoryId} onChange={set("categoryId")}>
              <option value="">Select category</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label={isExp ? "Paid from" : "Received into"} htmlFor={`${id}-m`} error={s.fieldErrors.moneyAccountId} required>
            <Select id={`${id}-m`} value={v.moneyAccountId} onChange={set("moneyAccountId")}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          <Field label="Reference" htmlFor={`${id}-r`} error={s.fieldErrors.reference} hint="Bill, voucher or transaction no."><Input id={`${id}-r`} value={v.reference} onChange={set("reference")} /></Field>
          <Field label="Description" htmlFor={`${id}-desc`} error={s.fieldErrors.description}><Input id={`${id}-desc`} value={v.description} onChange={set("description")} /></Field>
          <p className="text-xs text-zinc-500 sm:col-span-2">It posts to the books when saved. A mistake is corrected by reversing it and entering it again.</p>
        </form>
      </Dialog>
    </>
  );
}

/** New or edit an expense / income category and the ledger account it posts to. */
export function CategoryDialog({ kind, accounts, category }: {
  kind: "EXPENSE" | "INCOME"; accounts: { id: string; code: string; name: string }[];
  category?: { id: string; name: string; coaId: string; isActive: boolean };
}) {
  const initial = { name: category?.name ?? "", coaId: category?.coaId ?? "", isActive: category?.isActive ?? true };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const base = kind === "EXPENSE" ? "/api/v1/expense-categories" : "/api/v1/income-categories";
  const id = `cat-${kind}-${category?.id ?? "new"}`;
  return (
    <>
      {category
        ? <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`Edit ${category.name}`}><Pencil className="h-4 w-4" /></Button>
        : <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New category</Button>}
      <Dialog open={open} onClose={close} size="sm" title={category ? `Edit ${category.name}` : "New category"}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={id} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={id} noValidate className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(category ? `${base}/${category.id}` : base, { method: category ? "PATCH" : "POST", body: v }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <Field label="Name" htmlFor={`${id}-n`} error={s.fieldErrors.name} required><Input id={`${id}-n`} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
          <Field label="Ledger account" htmlFor={`${id}-a`} error={s.fieldErrors.coaId} required hint="Changing it affects new entries only.">
            <Select id={`${id}-a`} value={v.coaId} onChange={(e) => setV({ ...v, coaId: e.target.value })}>
              <option value="">Select account</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </Select>
          </Field>
          <Checkbox label="Active" checked={v.isActive} onChange={(e) => setV({ ...v, isActive: e.target.checked })} />
        </form>
      </Dialog>
    </>
  );
}
