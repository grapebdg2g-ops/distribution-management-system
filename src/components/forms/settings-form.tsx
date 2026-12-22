"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Lock } from "lucide-react";
import { api, ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";

export interface SettingDefView {
  key: string; section: string; label: string; help?: string; input: "boolean" | "text" | "number" | "select";
  options?: { value: string; label: string }[]; sensitive: boolean; adminOnly?: boolean; unavailable?: string;
}

export function SettingsForm({ defs, values, canEdit, canApprove, isAdmin = false }: { defs: SettingDefView[]; values: Record<string, unknown>; canEdit: boolean; canApprove: boolean; isAdmin?: boolean }) {
  const router = useRouter();
  const [v, setV] = useState<Record<string, unknown>>(values);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const sections = useMemo(() => [...new Set(defs.map((d) => d.section))], [defs]);
  const changed = defs.filter((d) => JSON.stringify(v[d.key]) !== JSON.stringify(values[d.key]));

  async function save() {
    setBusy(true); setMsg(null); setFieldErrors({});
    try {
      const payload = Object.fromEntries(changed.map((d) => [d.key, v[d.key]]));
      await api("/api/v1/settings/system", { method: "PATCH", body: { values: payload } });
      setMsg({ tone: "success", text: "Settings saved." });
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError) { setMsg({ tone: "error", text: e.message }); setFieldErrors(e.fieldErrors); }
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      {!canApprove && defs.some((d) => d.sensitive) && <Alert tone="info">Settings marked with a lock are sensitive (e.g. VAT, stock policy) and can only be changed by an Admin.</Alert>}
      {sections.map((section) => (
        <Card key={section}>
          <CardHeader title={section} />
          <CardBody className="grid gap-4 md:grid-cols-2">
            {defs.filter((d) => d.section === section).map((d) => {
              const disabled = !canEdit || (d.sensitive && !canApprove) || (!!d.adminOnly && !isAdmin) || !!d.unavailable;
              const id = `s-${d.key}`;
              const label = d.label;
              if (d.input === "boolean") {
                return (
                  <div key={d.key} className="flex items-start justify-between gap-4 rounded-lg border border-zinc-100 p-3 md:col-span-1">
                    <div>
                      <label htmlFor={id} className="flex items-center gap-1.5 text-sm font-medium text-zinc-800">{label}{d.sensitive && <Lock className="h-3.5 w-3.5 text-zinc-400" aria-label="Sensitive" />}</label>
                      {d.help && <p className="mt-0.5 text-xs text-zinc-500">{d.help}</p>}
                      {d.unavailable && <p className="mt-0.5 text-xs font-medium text-zinc-500">{d.unavailable}</p>}
                      {fieldErrors[d.key] && <p className="text-xs text-red-600">{fieldErrors[d.key][0]}</p>}
                    </div>
                    <input id={id} type="checkbox" role="switch" className="mt-1 h-5 w-5 accent-brand-700" checked={!!v[d.key]} disabled={disabled} onChange={(e) => setV({ ...v, [d.key]: e.target.checked })} />
                  </div>
                );
              }
              return (
                <Field key={d.key} label={`${label}${d.sensitive ? " 🔒" : ""}`} htmlFor={id} hint={d.help} error={fieldErrors[d.key]}>
                  {d.input === "select" ? (
                    <Select id={id} value={String(v[d.key] ?? "")} disabled={disabled} onChange={(e) => setV({ ...v, [d.key]: e.target.value })}>
                      {d.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </Select>
                  ) : (
                    <Input id={id} inputMode={d.input === "number" ? "decimal" : undefined} value={String(v[d.key] ?? "")} disabled={disabled} onChange={(e) => setV({ ...v, [d.key]: e.target.value })} />
                  )}
                </Field>
              );
            })}
          </CardBody>
        </Card>
      ))}
      {canEdit && (
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={!changed.length || busy} onClick={() => { setV(values); setMsg(null); setFieldErrors({}); }}>Discard</Button>
          <Button onClick={save} loading={busy} disabled={!changed.length}>Save {changed.length > 0 && `(${changed.length})`}</Button>
        </div>
      )}
    </div>
  );
}
