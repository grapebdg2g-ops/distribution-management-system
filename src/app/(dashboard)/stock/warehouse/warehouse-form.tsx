"use client";
import { useState } from "react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

export function WarehouseForm({ initial }: { initial: { name: string; address: string } }) {
  const [v, setV] = useState(initial);
  const [saved, setSaved] = useState(false);
  const s = useSubmit();
  return (
    <form noValidate className="grid max-w-xl gap-4" onSubmit={(e) => { e.preventDefault(); setSaved(false); void s.run(() => api("/api/v1/warehouse", { method: "PATCH", body: v }), () => setSaved(true)); }}>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      {saved && <Alert tone="success">Saved.</Alert>}
      <Field label="Name" htmlFor="wh-name" error={s.fieldErrors.name} required><Input id="wh-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
      <Field label="Address" htmlFor="wh-addr" error={s.fieldErrors.address}><Textarea id="wh-addr" rows={2} value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} /></Field>
      <div><Button type="submit" loading={s.busy}>Save</Button></div>
    </form>
  );
}
