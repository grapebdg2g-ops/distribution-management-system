"use client";
import { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

type U = { id: string; username: string; fullName: string; role: { name: string } };

/** Link a login to an employee who is not an SR/DSR, or unlink it. */
export function LinkLoginDialog({ employeeId, name, current }: { employeeId: string; name: string; current: { id: string; username: string } | null }) {
  const [open, setOpen] = useState(false);
  const [users, setUsers] = useState<U[] | null>(null);
  const [userId, setUserId] = useState(current?.id ?? "");
  const s = useSubmit();
  useEffect(() => {
    if (!open || users) return;
    api<U[]>(`/api/v1/employees/linkable-users${current ? `?keep=${encodeURIComponent(current.id)}` : ""}`).then(setUsers).catch(() => setUsers([]));
  }, [open, users, current]);
  const close = () => { setOpen(false); setUserId(current?.id ?? ""); s.reset(); };
  const fid = `elink-${employeeId}`;
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><KeyRound className="h-4 w-4" />{current ? "Change login" : "Link login"}</Button>
      <Dialog open={open} onClose={close} title={`Login for ${name}`}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={fid} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={fid} noValidate className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(`/api/v1/employees/${employeeId}/user`, { method: "PUT", body: { userId: userId || null } }), () => { setUsers(null); close(); });
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <Alert tone="info">Link only the employee&apos;s own login. Super Admin accounts and accounts linked to another staff record are not offered.</Alert>
          <Field label="User account" htmlFor={`${fid}-u`} error={s.fieldErrors.userId}>
            <Select id={`${fid}-u`} value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">— No linked login —</option>
              {(users ?? []).map((u) => <option key={u.id} value={u.id}>{u.fullName} ({u.username} · {u.role.name})</option>)}
            </Select>
          </Field>
        </form>
      </Dialog>
    </>
  );
}
