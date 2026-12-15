import { ShieldAlert } from "lucide-react";

export function PageHeader({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold text-zinc-900">{title}</h1>
        {description && <p className="mt-0.5 text-sm text-zinc-500">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function AccessDenied() {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-xl border border-zinc-200 bg-white p-8 text-center">
      <ShieldAlert className="mx-auto h-10 w-10 text-brand-600" aria-hidden />
      <h1 className="mt-3 text-lg font-semibold">Access denied</h1>
      <p className="mt-1 text-sm text-zinc-500">Your role does not include permission to view this page. Ask an administrator if you need access.</p>
    </div>
  );
}
