"use client";
import { useState } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Alert } from "@/components/ui/alert";
import { api } from "@/lib/api-client";
import { useSubmit } from "./use-submit";

/** A button that asks for confirmation, then calls the API. */
export function ConfirmAction({ label, title, message, path, method = "POST", body, idempotent, confirmLabel, variant = "outline", danger, icon, size, onDone }: {
  label: string; title: string; message: React.ReactNode; path: string; method?: string; body?: unknown; idempotent?: boolean;
  confirmLabel?: string; variant?: ButtonProps["variant"]; danger?: boolean; icon?: React.ReactNode; size?: ButtonProps["size"]; onDone?: (r: unknown) => void;
}) {
  const [open, setOpen] = useState(false);
  const s = useSubmit();
  const close = () => { setOpen(false); s.reset(); };
  return (
    <>
      <Button variant={variant} size={size} onClick={() => setOpen(true)}>{icon}{label}</Button>
      <Dialog open={open} onClose={close} title={title} size="sm" footer={<>
        <Button variant="outline" onClick={close}>Cancel</Button>
        <Button variant={danger ? "danger" : "primary"} loading={s.busy} onClick={() => void s.run(() => api(path, { method, body, idempotent }), (r) => { close(); onDone?.(r); })}>{confirmLabel ?? label}</Button>
      </>}>
        {s.error && <Alert tone="error" className="mb-3">{s.error}</Alert>}
        <div className="text-sm text-zinc-600">{message}</div>
      </Dialog>
    </>
  );
}
