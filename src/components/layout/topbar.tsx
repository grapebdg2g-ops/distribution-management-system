"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, Boxes, Info, LogOut, Menu, Settings, UserCircle2, CheckCheck } from "lucide-react";
import { api, hasPerm } from "@/lib/api-client";
import { formatDateTime } from "@/lib/dates";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";

export interface ShellInfo {
  companyName: string;
  hasLogo: boolean;
  financialYear: string | null;
  user: { fullName: string; username: string; roleName: string };
  permissions: string[];
  /** SR self-service account (P5-Q5). */
  selfService: boolean;
  unread: number;
  version: string;
}

interface NotificationRow { id: string; title: string; body: string | null; link: string | null; readAt: string | null; createdAt: string }

function useOutside(ref: React.RefObject<HTMLElement | null>, onOut: () => void) {
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onOut(); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [ref, onOut]);
}

function Notifications({ initialUnread }: { initialUnread: number }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<NotificationRow[] | null>(null);
  const [unread, setUnread] = useState(initialUnread);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useOutside(ref, () => setOpen(false));

  const load = async () => {
    try {
      const d = await api<{ rows: NotificationRow[]; unread: number }>("/api/v1/notifications");
      setRows(d.rows);
      setUnread(d.unread);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const toggle = () => { setOpen(!open); if (!open) void load(); };
  const readOne = async (id: string) => { await api(`/api/v1/notifications/${id}/read`, { method: "POST" }); await load(); };
  const readAll = async () => { await api("/api/v1/notifications/read-all", { method: "POST" }); await load(); };

  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={toggle} className="relative rounded-lg p-2 text-zinc-600 hover:bg-zinc-100" aria-label={`Notifications (${unread} unread)`} aria-expanded={open}>
        <Bell className="h-5 w-5" />
        {unread > 0 && <span className="absolute right-1 top-1 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-80 rounded-xl border border-zinc-200 bg-white shadow-lg">
          <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-2.5">
            <p className="text-sm font-semibold">Notifications</p>
            {unread > 0 && <button onClick={readAll} className="inline-flex items-center gap-1 text-xs text-brand-700 hover:underline"><CheckCheck className="h-3.5 w-3.5" />Mark all read</button>}
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {error && <li className="px-4 py-6 text-center text-sm text-red-600">{error}</li>}
            {!error && rows === null && <li className="px-4 py-6 text-center text-sm text-zinc-500">Loading…</li>}
            {!error && rows?.length === 0 && <li className="px-4 py-6 text-center text-sm text-zinc-500">You&apos;re all caught up.</li>}
            {rows?.map((n) => (
              <li key={n.id} className={cn("border-b border-zinc-50 px-4 py-3 last:border-0", !n.readAt && "bg-brand-50/60")}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    {n.link ? <Link href={n.link} className="text-sm font-medium text-zinc-900 hover:underline" onClick={() => readOne(n.id)}>{n.title}</Link> : <p className="text-sm font-medium text-zinc-900">{n.title}</p>}
                    {n.body && <p className="mt-0.5 text-xs text-zinc-600">{n.body}</p>}
                    <p className="mt-1 text-[11px] text-zinc-400">{formatDateTime(n.createdAt)}</p>
                  </div>
                  {!n.readAt && <button onClick={() => readOne(n.id)} className="shrink-0 text-[11px] text-brand-700 hover:underline">Mark read</button>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ProfileMenu({ user }: { user: ShellInfo["user"] }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();
  useOutside(ref, () => setOpen(false));
  const logout = async () => {
    setBusy(true);
    try { await api("/api/v1/auth/logout", { method: "POST" }); } finally { router.replace("/login"); router.refresh(); }
  };
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen(!open)} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-zinc-100" aria-expanded={open} aria-label="User menu">
        <UserCircle2 className="h-7 w-7 text-brand-700" />
        <span className="hidden text-left sm:block">
          <span className="block text-sm font-medium leading-4 text-zinc-900">{user.fullName}</span>
          <span className="block text-[11px] text-zinc-500">{user.roleName}</span>
        </span>
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-56 rounded-xl border border-zinc-200 bg-white py-1 shadow-lg">
          <p className="border-b border-zinc-100 px-4 py-2 text-xs text-zinc-500">Signed in as <span className="font-medium text-zinc-800">{user.username}</span></p>
          <Link href="/profile" onClick={() => setOpen(false)} className="flex items-center gap-2 px-4 py-2 text-sm text-zinc-700 hover:bg-zinc-50"><UserCircle2 className="h-4 w-4" />My profile</Link>
          <button onClick={logout} disabled={busy} className="flex w-full items-center gap-2 px-4 py-2 text-sm text-red-600 hover:bg-red-50"><LogOut className="h-4 w-4" />{busy ? "Signing out…" : "Logout"}</button>
        </div>
      )}
    </div>
  );
}

export function Topbar({ info, onMenu }: { info: ShellInfo; onMenu: () => void }) {
  const [about, setAbout] = useState(false);
  return (
    <header className="no-print sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-zinc-200 bg-white px-4 lg:px-6">
      <button type="button" onClick={onMenu} className="rounded-lg p-2 text-zinc-600 hover:bg-zinc-100 lg:hidden" aria-label="Open menu"><Menu className="h-5 w-5" /></button>
      <Link href="/" className="flex min-w-0 items-center gap-2">
        {info.hasLogo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src="/api/v1/settings/company/logo" alt="" className="h-9 w-9 rounded-md object-contain" />
        ) : (
          <span className="flex h-9 w-9 items-center justify-center rounded-md bg-brand-100 text-brand-700"><Boxes className="h-5 w-5" /></span>
        )}
        <span className="truncate text-sm font-semibold text-zinc-900 sm:text-base">{info.companyName}</span>
      </Link>
      {info.financialYear && <span className="hidden rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-medium text-brand-700 md:inline">{info.financialYear}</span>}
      <div className="ml-auto flex items-center gap-1">
        <Notifications initialUnread={info.unread} />
        <button type="button" onClick={() => setAbout(true)} className="rounded-lg p-2 text-zinc-600 hover:bg-zinc-100" aria-label="System information"><Info className="h-5 w-5" /></button>
        {hasPerm(info.permissions, "settings:VIEW") && (
          <Link href="/settings" className="rounded-lg p-2 text-zinc-600 hover:bg-zinc-100" aria-label="Settings"><Settings className="h-5 w-5" /></Link>
        )}
        <ProfileMenu user={info.user} />
      </div>
      <Dialog open={about} onClose={() => setAbout(false)} title="System information" size="sm">
        <dl className="grid grid-cols-[auto,1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-zinc-500">Application</dt><dd>DMS — Distribution Management System</dd>
          <dt className="text-zinc-500">Version</dt><dd className="num">{info.version}</dd>
          <dt className="text-zinc-500">Company</dt><dd>{info.companyName}</dd>
          <dt className="text-zinc-500">Financial year</dt><dd>{info.financialYear ?? "Not set"}</dd>
          <dt className="text-zinc-500">Currency</dt><dd>Bangladeshi Taka (৳ BDT)</dd>
          <dt className="text-zinc-500">Time zone</dt><dd>Asia/Dhaka (UTC+06:00)</dd>
          <dt className="text-zinc-500">Date format</dt><dd>DD-MM-YYYY</dd>
          <dt className="text-zinc-500">Accounting</dt><dd>Double-entry · Perpetual inventory · Weighted average cost</dd>
          <dt className="text-zinc-500">Your role</dt><dd>{info.user.roleName}</dd>
        </dl>
      </Dialog>
    </header>
  );
}
