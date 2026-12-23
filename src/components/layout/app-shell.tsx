"use client";
import { useState } from "react";
import { Sidebar } from "./sidebar";
import { Topbar, type ShellInfo } from "./topbar";

export function AppShell({ info, children }: { info: ShellInfo; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-h-full">
      <Sidebar permissions={info.permissions} selfService={info.selfService} open={open} onNavigate={() => setOpen(false)} />
      {open && <div className="fixed inset-0 z-30 bg-zinc-900/40 lg:hidden" onClick={() => setOpen(false)} aria-hidden />}
      <div className="lg:pl-64">
        <Topbar info={info} onMenu={() => setOpen(true)} />
        <main className="mx-auto max-w-[1400px] p-4 lg:p-6">{children}</main>
      </div>
    </div>
  );
}
