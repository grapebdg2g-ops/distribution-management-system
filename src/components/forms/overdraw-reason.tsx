"use client";
import { Field, Textarea } from "@/components/ui/form";

/**
 * Shown after a payment was refused for lack of money (INSUFFICIENT_FUNDS) when the policy lets this
 * user override: a reason is required, and the server audits it. Otherwise nothing is rendered.
 */
export function OverdrawReason({ id, details, value, onChange, error, className }: {
  id: string; details: Record<string, unknown> | null; value: string; onChange: (v: string) => void; error?: string[]; className?: string;
}) {
  if (details?.code !== "INSUFFICIENT_FUNDS" || !details.canOverride) return null;
  return (
    <Field label="Reason for letting the account go below zero" htmlFor={id} error={error} required className={className}
      hint="Recorded in the audit log with your name. Submit again to confirm.">
      <Textarea id={id} rows={2} value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}
