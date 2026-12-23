"use client";
import { ConfirmAction } from "@/components/forms/confirm-action";

/** FAILED → QUEUED (messaging:CREATE, OD-21). */
export function RetryButton({ id }: { id: string }) {
  return (
    <ConfirmAction label="Queue again" title="Queue this message again?" confirmLabel="Queue again" size="sm" path={`/api/v1/messaging/messages/${id}/retry`}
      message="The same message goes back to the queue. The attempts so far are kept and five more are allowed." />
  );
}
