"use client";
import { useRouter } from "next/navigation";

export function PrintControls({ children }: { children?: React.ReactNode }) {
  const router = useRouter();
  return (
    <div className="no-print mb-3 flex gap-2">
      <button type="button" onClick={() => window.print()} className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700">Print</button>
      {children}
      <button type="button" onClick={() => router.back()} className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50">Back</button>
    </div>
  );
}
