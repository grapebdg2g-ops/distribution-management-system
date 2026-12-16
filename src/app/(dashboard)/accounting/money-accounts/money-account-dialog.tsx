"use client";
import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

type V = { name: string; kind: string; bankName: string; branch: string; accountNumber: string };
const empty: V = { name: "", kind: "CASH", bankName: "", branch: "", accountNumber: "" };

/** New money account (its ledger account is created with it), or edit its details. The kind never changes. */
export function MoneyAccountDialog({ account }: { account?: V & { id: string } }) {
  const initial = account ?? empty;
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<V>(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const set = (k: keyof V) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  const id = `ma-${account?.id ?? "new"}`;
  const body = { name: v.name, bankName: v.bankName, branch: v.branch, accountNumber: v.accountNumber, ...(account ? {} : { kind: v.kind }) };
  return (
    <>
      {account
        ? <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`Edit ${account.name}`}><Pencil className="h-4 w-4" /></Button>
        : <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New money account</Button>}
      <Dialog open={open} onClose={close} size="sm" title={account ? `Edit ${account.name}` : "New money account"}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={id} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={id} noValidate className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(account ? `/api/v1/money-accounts/${account.id}` : "/api/v1/money-accounts", { method: account ? "PATCH" : "POST", body }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          {!account && (
            <Field label="Kind" htmlFor={`${id}-k`} error={s.fieldErrors.kind} required hint="A cash account (e.g. Petty Cash) gets its own ledger account next to Cash in Hand.">
              <Select id={`${id}-k`} value={v.kind} onChange={set("kind")}>
                <option value="CASH">Cash (e.g. Petty Cash)</option><option value="BANK">Bank account</option><option value="MOBILE_BANKING">Mobile banking (bKash, Nagad, Rocket)</option>
              </Select>
            </Field>
          )}
          <Field label="Name" htmlFor={`${id}-n`} error={s.fieldErrors.name} required><Input id={`${id}-n`} value={v.name} onChange={set("name")} /></Field>
          {(account ? account.kind : v.kind) !== "CASH" && (
            <>
              <Field label={(account ? account.kind : v.kind) === "BANK" ? "Bank name" : "Provider"} htmlFor={`${id}-b`} error={s.fieldErrors.bankName} required={(account ? account.kind : v.kind) === "BANK"}>
                <Input id={`${id}-b`} value={v.bankName} onChange={set("bankName")} />
              </Field>
              <Field label="Branch" htmlFor={`${id}-br`} error={s.fieldErrors.branch}><Input id={`${id}-br`} value={v.branch} onChange={set("branch")} /></Field>
              <Field label="Account / wallet number" htmlFor={`${id}-no`} error={s.fieldErrors.accountNumber} hint="Shown masked in lists."><Input id={`${id}-no`} value={v.accountNumber} onChange={set("accountNumber")} /></Field>
            </>
          )}
        </form>
      </Dialog>
    </>
  );
}
