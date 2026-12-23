"use client";
import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

/** Create or rename a managed area (P5-Q3, sr:EDIT). Names are unique ignoring case and spacing. */
export function AreaDialog({ area }: { area?: { id: string; name: string; description: string } }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(area?.name ?? "");
  const [description, setDescription] = useState(area?.description ?? "");
  const s = useSubmit();
  const close = () => { setOpen(false); s.reset(); if (!area) { setName(""); setDescription(""); } };
  const fid = `area-${area?.id ?? "new"}`;
  return (
    <>
      {area
        ? <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`Edit area ${area.name}`}><Pencil className="h-4 w-4" /></Button>
        : <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New area</Button>}
      <Dialog open={open} onClose={close} size="sm" title={area ? `Edit area ${area.name}` : "New area"}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={fid} type="submit" loading={s.busy}>Save</Button></>}>
        <form id={fid} noValidate className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          void s.run(() => api(area ? `/api/v1/areas/${area.id}` : "/api/v1/areas", { method: area ? "PATCH" : "POST", body: { name, description } }), close);
        }}>
          {s.error && <Alert tone="error">{s.error}</Alert>}
          <Field label="Area name" htmlFor={`${fid}-n`} error={s.fieldErrors.name} required><Input id={`${fid}-n`} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Description" htmlFor={`${fid}-d`} error={s.fieldErrors.description}><Textarea id={`${fid}-d`} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        </form>
      </Dialog>
    </>
  );
}
