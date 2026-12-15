"use client";
import { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { BackdatedRetry } from "@/components/forms/backdated-retry";
import { OverdrawReason } from "@/components/forms/overdraw-reason";

export function PostSalesReturnButton({ id }: { id: string }) {
  const s = useSubmit();
  const [overdraw, setOverdraw] = useState("");
  const post = (useTodayDate = false) => void s.run(() => api(`/api/v1/sales-returns/${id}/post`, { body: { useTodayDate, overdrawReason: overdraw || null }, idempotent: true }));
  return (
    <div className="flex flex-col items-end gap-2">
      <Button loading={s.busy} onClick={() => post()}><CheckCircle2 className="h-4 w-4" />Post return</Button>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <OverdrawReason id={`sr-o-${id}`} className="w-80" details={s.details} value={overdraw} onChange={setOverdraw} error={s.fieldErrors.overdrawReason} />
      <BackdatedRetry details={s.details} busy={s.busy} onRetry={() => post(true)} />
    </div>
  );
}
