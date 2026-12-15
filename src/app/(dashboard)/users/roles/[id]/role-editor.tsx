"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { Dialog } from "@/components/ui/dialog";

const LABEL: Record<string, string> = { VIEW: "View", CREATE: "Create", EDIT: "Edit", POST: "Post", APPROVE: "Approve", DELETE: "Delete", EXPORT: "Export", PRINT: "Print" };

export function RoleEditor({ role, modules, actions, readOnly, canDelete }: {
  role: { id: string; name: string; description: string; permissions: string[]; isSystem: boolean } | null;
  modules: { key: string; label: string; actions: string[] }[];
  actions: string[];
  readOnly: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [perms, setPerms] = useState(new Set(role?.permissions ?? ["dashboard:VIEW"]));
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const toggle = (k: string) => {
    const next = new Set(perms);
    if (next.has(k)) next.delete(k);
    else {
      next.add(k);
      const [m] = k.split(":");
      next.add(`${m}:VIEW`); // any action implies view
    }
    setPerms(next);
    setSaved(false);
  };
  const toggleRow = (m: { key: string; actions: string[] }) => {
    const all = m.actions.every((a) => perms.has(`${m.key}:${a}`));
    const next = new Set(perms);
    m.actions.forEach((a) => (all ? next.delete(`${m.key}:${a}`) : next.add(`${m.key}:${a}`)));
    setPerms(next);
    setSaved(false);
  };

  async function save() {
    setBusy(true); setError(null); setFieldErrors({});
    try {
      const body = { name, description, permissions: [...perms] };
      if (role) {
        await api(`/api/v1/roles/${role.id}`, { method: "PATCH", body });
        setSaved(true);
        router.refresh();
      } else {
        await api<{ id: string }>("/api/v1/roles", { body });
        router.push("/users/roles");
        router.refresh();
      }
    } catch (e) {
      if (e instanceof ApiError) { setError(e.message); setFieldErrors(e.fieldErrors); }
    } finally { setBusy(false); }
  }

  async function remove() {
    setBusy(true);
    try { await api(`/api/v1/roles/${role!.id}`, { method: "DELETE" }); router.push("/users/roles"); router.refresh(); }
    catch (e) { setError(e instanceof ApiError ? e.message : "Delete failed"); setConfirmDelete(false); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      {error && <Alert tone="error">{error}</Alert>}
      {saved && <Alert tone="success">Role saved. Users with this role get the new permissions on their next request.</Alert>}
      <Card>
        <CardBody className="grid gap-4 md:grid-cols-2">
          <Field label="Role name" htmlFor="name" error={fieldErrors.name} required><Input id="name" value={name} disabled={readOnly} onChange={(e) => { setName(e.target.value); setSaved(false); }} /></Field>
          <Field label="Description" htmlFor="description" error={fieldErrors.description}><Textarea id="description" rows={1} value={description} disabled={readOnly} onChange={(e) => { setDescription(e.target.value); setSaved(false); }} /></Field>
        </CardBody>
      </Card>
      <Card>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-zinc-50">
              <tr>
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-zinc-500">Module</th>
                {actions.map((a) => <th key={a} className="px-3 py-2.5 text-center text-xs font-semibold uppercase tracking-wide text-zinc-500">{LABEL[a]}</th>)}
                {!readOnly && <th className="px-3 py-2.5" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {modules.map((m) => (
                <tr key={m.key} className="hover:bg-brand-50/40">
                  <td className="px-4 py-2 font-medium text-zinc-800">{m.label}</td>
                  {actions.map((a) => {
                    const k = `${m.key}:${a}`;
                    return (
                      <td key={a} className="px-3 py-2 text-center">
                        {m.actions.includes(a) ? (
                          <input type="checkbox" aria-label={`${m.label}: ${LABEL[a]}`} className="h-4 w-4 accent-brand-700" checked={perms.has(k)} disabled={readOnly} onChange={() => toggle(k)} />
                        ) : <span className="text-zinc-300" aria-hidden>—</span>}
                      </td>
                    );
                  })}
                  {!readOnly && <td className="px-3 py-2 text-right"><button type="button" onClick={() => toggleRow(m)} className="text-xs text-brand-700 hover:underline">All</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <div className="flex flex-wrap justify-between gap-2">
        <div>{canDelete && <Button variant="danger" onClick={() => setConfirmDelete(true)}>Delete role</Button>}</div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => router.push("/users/roles")}>Back</Button>
          {!readOnly && <Button onClick={save} loading={busy}>{role ? "Save changes" : "Create role"}</Button>}
        </div>
      </div>
      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete role?" size="sm" footer={<><Button variant="outline" onClick={() => setConfirmDelete(false)}>Cancel</Button><Button variant="danger" loading={busy} onClick={remove}>Delete</Button></>}>
        <p className="text-sm text-zinc-600">This role will be removed. Roles that still have users cannot be deleted.</p>
      </Dialog>
    </div>
  );
}
