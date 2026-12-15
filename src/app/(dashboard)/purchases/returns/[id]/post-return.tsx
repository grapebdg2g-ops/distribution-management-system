"use client";
import { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

export function PostReturnButton({ id }: { id: string }) {
  const s = useSubmit();
  const [info, setInfo] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-end gap-2">
      <Button loading={s.busy} onClick={() => void s.run(() => api<{ status: string; message?: string }>(`/api/v1/purchase-returns/${id}/post`, { method: "POST", idempotent: true }), (r) => setInfo(r.status === "PENDING_APPROVAL" ? r.message ?? "Sent for approval" : null))}>
        <CheckCircle2 className="h-4 w-4" />Post return
      </Button>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      {info && <Alert tone="warning">{info}</Alert>}
    </div>
  );
}
