"use client";
import { CheckCircle2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { BackdatedRetry } from "@/components/forms/backdated-retry";

export function PostReturnButton({ id }: { id: string }) {
  const s = useSubmit();
  const post = (useTodayDate = false) => void s.run(() => api(`/api/v1/purchase-returns/${id}/post`, { body: { useTodayDate }, idempotent: true }));
  return (
    <div className="flex flex-col items-end gap-2">
      <Button loading={s.busy} onClick={() => post()}>
        <CheckCircle2 className="h-4 w-4" />Post return
      </Button>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <BackdatedRetry details={s.details} busy={s.busy} onRetry={() => post(true)} />
    </div>
  );
}
