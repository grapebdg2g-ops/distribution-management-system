"use client";
import { useState } from "react";
import { Send } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { OverdrawReason } from "@/components/forms/overdraw-reason";

/** Post a draft voucher. A JV above the approval limit or on 3900 is sent for approval instead (D1, C1). */
export function PostVoucherButton({ id, disabled, needsApproval }: { id: string; disabled: boolean; needsApproval: string | null }) {
  const [open, setOpen] = useState(false);
  const [overdraw, setOverdraw] = useState("");
  const s = useSubmit();
  const close = () => { setOpen(false); setOverdraw(""); s.reset(); };
  return (
    <>
      <Button onClick={() => setOpen(true)} disabled={disabled} title={disabled ? "Debits must equal credits before posting" : undefined}>
        <Send className="h-4 w-4" />{needsApproval ? "Submit for approval" : "Post"}
      </Button>
      <Dialog open={open} onClose={close} size="sm" title={needsApproval ? "Submit for approval" : "Post voucher"}
        // After posting or submitting, the page refreshes and shows the new status (and a "waiting for approval" notice).
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button loading={s.busy} onClick={() => void s.run(
          () => api(`/api/v1/vouchers/${id}/post`, { body: { overdraw: overdraw ? { reason: overdraw } : null }, idempotent: true }),
          close,
        )}>{needsApproval ? "Submit" : "Post"}</Button></>}>
        <div className="space-y-3">
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <OverdrawReason id={`post-${id}-o`} details={s.details} value={overdraw} onChange={setOverdraw} />
          <p className="text-sm text-zinc-600">
            {needsApproval
              ? `This journal voucher needs approval because ${needsApproval}. It cannot be edited while it waits; another user with accounting approval rights must approve it, and it posts when approved.`
              : "The voucher gets its number and posts to the books. A posted voucher cannot be edited or deleted, only reversed."}
          </p>
        </div>
      </Dialog>
    </>
  );
}
