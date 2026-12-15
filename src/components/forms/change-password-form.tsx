"use client";
import { useState } from "react";
import { api, ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";

export function ChangePasswordForm({ onDone }: { onDone?: () => void }) {
  const [v, setV] = useState({ currentPassword: "", newPassword: "", confirmPassword: "" });
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [msg, setMsg] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setMsg(null);
    try {
      await api("/api/v1/auth/change-password", { body: v });
      setV({ currentPassword: "", newPassword: "", confirmPassword: "" });
      setMsg({ tone: "success", text: "Password changed. Other devices have been signed out." });
      onDone?.();
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fieldErrors);
        setMsg({ tone: "error", text: err.message });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <Field label="Current password" htmlFor="currentPassword" error={errors.currentPassword} required>
        <Input id="currentPassword" type="password" autoComplete="current-password" value={v.currentPassword} onChange={set("currentPassword")} />
      </Field>
      <Field label="New password" htmlFor="newPassword" error={errors.newPassword} hint="At least 10 characters, including a letter and a number." required>
        <Input id="newPassword" type="password" autoComplete="new-password" value={v.newPassword} onChange={set("newPassword")} />
      </Field>
      <Field label="Confirm new password" htmlFor="confirmPassword" error={errors.confirmPassword} required>
        <Input id="confirmPassword" type="password" autoComplete="new-password" value={v.confirmPassword} onChange={set("confirmPassword")} />
      </Field>
      <Button type="submit" loading={busy}>Change password</Button>
    </form>
  );
}
