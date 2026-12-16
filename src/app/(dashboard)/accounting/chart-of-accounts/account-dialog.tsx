"use client";
import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

type Group = { id: string; code: string; name: string; type: string };
type Account = { id: string; code: string; name: string; parentId: string | null; isGroup: boolean; isSystem: boolean; posted: boolean };

/**
 * Create an account under a group, or edit one. A system account or an account with postings can only be
 * renamed (D3, C5); the server and the database refuse anything else.
 */
export function AccountDialog({ groups, account }: { groups: Group[]; account?: Account }) {
  const nameOnly = !!account && (account.isSystem || account.posted);
  const initial = { code: account?.code ?? "", name: account?.name ?? "", parentId: account?.parentId ?? "", isGroup: account?.isGroup ?? false };
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(initial); s.reset(); };
  const id = `acc-${account?.id ?? "new"}`;
  const submit = () => account
    ? api(`/api/v1/accounts/${account.id}`, { method: "PATCH", body: nameOnly ? { name: v.name } : { name: v.name, code: v.code, parentId: v.parentId || undefined } })
    : api("/api/v1/accounts", { method: "POST", body: v });
  return (
    <>
      {account
        ? <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`Edit ${account.code} ${account.name}`}><Pencil className="h-4 w-4" /></Button>
        : <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New account</Button>}
      <Dialog open={open} onClose={close} size="sm" title={account ? `Edit ${account.code} ${account.name}` : "New account"}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={id} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={id} noValidate className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void s.run(submit, close); }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          {nameOnly && <Alert tone="info">{account?.isSystem ? "This is a system account: only its name can change." : "This account has postings: its code and group stay as they are so past records keep their meaning."}</Alert>}
          {!nameOnly && (
            <Field label="Group" htmlFor={`${id}-p`} error={s.fieldErrors.parentId} required hint="The account takes its type from the group.">
              <Select id={`${id}-p`} value={v.parentId} onChange={(e) => setV({ ...v, parentId: e.target.value })}>
                <option value="">Select a group…</option>
                {groups.map((g) => <option key={g.id} value={g.id}>{g.code} {g.name} ({g.type.toLowerCase()})</option>)}
              </Select>
            </Field>
          )}
          {!nameOnly && <Field label="Code" htmlFor={`${id}-c`} error={s.fieldErrors.code} required hint="3 to 8 digits, e.g. 6150"><Input id={`${id}-c`} inputMode="numeric" value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} /></Field>}
          <Field label="Name" htmlFor={`${id}-n`} error={s.fieldErrors.name} required><Input id={`${id}-n`} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
          {!account && <Checkbox label="This is a group (holds other accounts; entries cannot be posted to it)" checked={v.isGroup} onChange={(e) => setV({ ...v, isGroup: e.target.checked })} />}
        </form>
      </Dialog>
    </>
  );
}
