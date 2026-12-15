"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, LogOut, MoreHorizontal, Pencil, Plus, Unlock, UserCheck, UserX } from "lucide-react";
import { api, ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";

type Role = { id: string; name: string };
type U = { id: string; username: string; fullName: string; email: string; mobile: string; roleId: string; status: string };

function useSubmit() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const run = async (fn: () => Promise<unknown>, onOk: () => void) => {
    setBusy(true); setError(null); setFieldErrors({});
    try { await fn(); onOk(); router.refresh(); }
    catch (e) { if (e instanceof ApiError) { setError(e.message); setFieldErrors(e.fieldErrors); } else setError("Request failed"); }
    finally { setBusy(false); }
  };
  return { busy, error, fieldErrors, run, reset: () => { setError(null); setFieldErrors({}); } };
}

export function CreateUserButton({ roles }: { roles: Role[] }) {
  const [open, setOpen] = useState(false);
  const empty = { username: "", fullName: "", email: "", mobile: "", roleId: "", password: "", mustChangePassword: true };
  const [v, setV] = useState(empty);
  const s = useSubmit();
  const close = () => { setOpen(false); setV(empty); s.reset(); };
  return (
    <>
      <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New user</Button>
      <Dialog open={open} onClose={close} title="Create user" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form="create-user" type="submit" loading={s.busy}>Create user</Button></>}>
        <form id="create-user" className="grid gap-4 sm:grid-cols-2" noValidate onSubmit={(e) => { e.preventDefault(); void s.run(() => api("/api/v1/users", { body: v }), close); }}>
          {s.error && <Alert tone="error" className="sm:col-span-2">{s.error}</Alert>}
          <Field label="Full name" htmlFor="fullName" error={s.fieldErrors.fullName} required><Input id="fullName" value={v.fullName} onChange={(e) => setV({ ...v, fullName: e.target.value })} /></Field>
          <Field label="Username" htmlFor="username" error={s.fieldErrors.username} required><Input id="username" autoComplete="off" value={v.username} onChange={(e) => setV({ ...v, username: e.target.value })} /></Field>
          <Field label="Email" htmlFor="email" error={s.fieldErrors.email}><Input id="email" type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
          <Field label="Mobile" htmlFor="mobile" error={s.fieldErrors.mobile} hint="e.g. 01712345678"><Input id="mobile" value={v.mobile} onChange={(e) => setV({ ...v, mobile: e.target.value })} /></Field>
          <Field label="Role" htmlFor="roleId" error={s.fieldErrors.roleId} required>
            <Select id="roleId" value={v.roleId} onChange={(e) => setV({ ...v, roleId: e.target.value })}>
              <option value="">Select a role</option>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          </Field>
          <Field label="Temporary password" htmlFor="password" error={s.fieldErrors.password} hint="10+ characters with a letter and a number" required><Input id="password" type="password" autoComplete="new-password" value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} /></Field>
          <Checkbox className="sm:col-span-2" label="Require password change at first login" checked={v.mustChangePassword} onChange={(e) => setV({ ...v, mustChangePassword: e.target.checked })} />
        </form>
      </Dialog>
    </>
  );
}

export function UserRowActions({ user, roles, locked, self }: { user: U; roles: Role[]; locked: boolean; self: boolean }) {
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<null | "edit" | "reset" | "confirm-status" | "confirm-logout">(null);
  const [v, setV] = useState(user);
  const [pw, setPw] = useState("");
  const s = useSubmit();
  const close = () => { setDialog(null); s.reset(); setPw(""); setV(user); };
  const open = (d: typeof dialog) => { setMenu(false); setDialog(d); };
  const item = "flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-zinc-700 hover:bg-zinc-50";

  return (
    <div className="relative inline-block text-left">
      <Button variant="ghost" size="sm" onClick={() => setMenu(!menu)} aria-label={`Actions for ${user.fullName}`} aria-expanded={menu}><MoreHorizontal className="h-4 w-4" /></Button>
      {menu && (
        <div className="absolute right-0 z-20 mt-1 w-52 rounded-lg border border-zinc-200 bg-white py-1 shadow-lg" onMouseLeave={() => setMenu(false)}>
          <button className={item} onClick={() => open("edit")}><Pencil className="h-4 w-4" />Edit</button>
          <button className={item} onClick={() => open("reset")}><KeyRound className="h-4 w-4" />Reset password</button>
          {locked && <button className={item} onClick={() => { setMenu(false); void s.run(() => api(`/api/v1/users/${user.id}/unlock`, { method: "POST" }), () => {}); }}><Unlock className="h-4 w-4" />Unlock account</button>}
          <button className={item} onClick={() => open("confirm-logout")}><LogOut className="h-4 w-4" />Sign out everywhere</button>
          {!self && (user.status === "ACTIVE"
            ? <button className={`${item} text-red-600`} onClick={() => open("confirm-status")}><UserX className="h-4 w-4" />Deactivate</button>
            : <button className={item} onClick={() => open("confirm-status")}><UserCheck className="h-4 w-4" />Activate</button>)}
        </div>
      )}
      {s.error && !dialog && <p className="mt-1 text-xs text-red-600">{s.error}</p>}

      <Dialog open={dialog === "edit"} onClose={close} title={`Edit ${user.fullName}`} footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={`edit-${user.id}`} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={`edit-${user.id}`} className="grid gap-4 sm:grid-cols-2" noValidate onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(`/api/v1/users/${user.id}`, { method: "PATCH", body: { fullName: v.fullName, email: v.email, mobile: v.mobile, ...(self ? {} : { roleId: v.roleId }) } }), close);
        }}>
          {s.error && <Alert tone="error" className="sm:col-span-2">{s.error}</Alert>}
          <Field label="Username" htmlFor={`u-${user.id}`}><Input id={`u-${user.id}`} value={user.username} disabled /></Field>
          <Field label="Full name" htmlFor={`fn-${user.id}`} error={s.fieldErrors.fullName} required><Input id={`fn-${user.id}`} value={v.fullName} onChange={(e) => setV({ ...v, fullName: e.target.value })} /></Field>
          <Field label="Email" htmlFor={`em-${user.id}`} error={s.fieldErrors.email}><Input id={`em-${user.id}`} type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
          <Field label="Mobile" htmlFor={`mo-${user.id}`} error={s.fieldErrors.mobile}><Input id={`mo-${user.id}`} value={v.mobile} onChange={(e) => setV({ ...v, mobile: e.target.value })} /></Field>
          <Field label="Role" htmlFor={`ro-${user.id}`} error={s.fieldErrors.roleId} hint={self ? "You cannot change your own role" : undefined}>
            <Select id={`ro-${user.id}`} value={v.roleId} disabled={self} onChange={(e) => setV({ ...v, roleId: e.target.value })}>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          </Field>
        </form>
      </Dialog>

      <Dialog open={dialog === "reset"} onClose={close} title={`Reset password — ${user.fullName}`} size="sm" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={`reset-${user.id}`} type="submit" loading={s.busy}>Reset password</Button></>}>
        <form id={`reset-${user.id}`} className="space-y-3" noValidate onSubmit={(e) => { e.preventDefault(); void s.run(() => api(`/api/v1/users/${user.id}/reset-password`, { body: { password: pw } }), close); }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <p className="text-sm text-zinc-600">The user will be signed out everywhere and must choose a new password at next sign-in.</p>
          <Field label="Temporary password" htmlFor={`pw-${user.id}`} error={s.fieldErrors.password} required><Input id={`pw-${user.id}`} type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        </form>
      </Dialog>

      <Dialog open={dialog === "confirm-status"} onClose={close} title={user.status === "ACTIVE" ? "Deactivate user?" : "Activate user?"} size="sm" footer={<>
        <Button variant="outline" onClick={close}>Cancel</Button>
        <Button variant={user.status === "ACTIVE" ? "danger" : "primary"} loading={s.busy} onClick={() => void s.run(() => api(`/api/v1/users/${user.id}`, { method: "PATCH", body: { status: user.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" } }), close)}>
          {user.status === "ACTIVE" ? "Deactivate" : "Activate"}
        </Button></>}>
        {s.error && <Alert tone="error" className="mb-3">{s.error}</Alert>}
        <p className="text-sm text-zinc-600">{user.status === "ACTIVE" ? `${user.fullName} will be signed out and unable to sign in. Their history is kept.` : `${user.fullName} will be able to sign in again.`}</p>
      </Dialog>

      <Dialog open={dialog === "confirm-logout"} onClose={close} title="Sign out everywhere?" size="sm" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button loading={s.busy} onClick={() => void s.run(() => api(`/api/v1/users/${user.id}/sessions`, { method: "DELETE" }), close)}>Sign out</Button></>}>
        {s.error && <Alert tone="error" className="mb-3">{s.error}</Alert>}
        <p className="text-sm text-zinc-600">All active sessions of {user.fullName}{self ? " except this one" : ""} will be ended immediately.</p>
      </Dialog>
    </div>
  );
}
