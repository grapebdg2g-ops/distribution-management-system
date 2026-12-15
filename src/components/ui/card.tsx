import { cn } from "@/lib/cn";

export function Card({ className, children }: { className?: string; children: React.ReactNode }) {
  return <section className={cn("rounded-xl border border-zinc-200 bg-white shadow-sm", className)}>{children}</section>;
}

export function CardHeader({ title, action, className, icon }: { title: React.ReactNode; action?: React.ReactNode; className?: string; icon?: React.ReactNode }) {
  return (
    <header className={cn("flex items-center justify-between gap-3 border-b border-zinc-100 px-4 py-3", className)}>
      <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-800">{icon}{title}</h2>
      {action}
    </header>
  );
}

export function CardBody({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn("p-4", className)}>{children}</div>;
}
