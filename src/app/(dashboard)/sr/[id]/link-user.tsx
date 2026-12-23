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

/** Link a user account to the SR/DSR for self-service (P5-Q5), or unlink it. */
export function LinkUserDialog({ repId, repName, current }: { repId: string; repName: string; current: { id: string; username: string } | null }) {
  const [open, setOpen] = useState(false);
  const [users, setUsers] = useState<U[] | null>(null);
  const [userId, setUserId] = useState(current?.id ?? "");
  const s = useSubmit();
  useEffect(() => {
    if (!open || users) return;
    api<U[]>(`/api/v1/sr/linkable-users${current ? `?keep=${encodeURIComponent(current.id)}` : ""}`).then(setUsers).catch(() => setUsers([]));
  }, [open, users, current]);
  const close = () => { setOpen(false); setUserId(current?.id ?? ""); s.reset(); };
  const fid = `link-${repId}`;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}><KeyRound className="h-4 w-4" />{current ? "Change login" : "Link login"}</Button>
      <Dialog open={open} onClose={close} title={`Self-service login for ${repName}`}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={fid} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={fid} noValidate className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(`/api/v1/sr/${repId}/user`, { method: "PUT", body: { userId: userId || null } }), () => { setUsers(null); close(); });
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <Alert tone="info">The linked account becomes an SR self-service account: it sees only this rep&apos;s assigned customers and their orders, invoices, collections and dues, whatever its role allows elsewhere. Link only the rep&apos;s own login.</Alert>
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
