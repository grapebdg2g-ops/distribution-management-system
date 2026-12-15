"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";

export function EditSequence({ seq }: { seq: { id: string; label: string; prefix: string; padding: number; nextNumber: number } }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ prefix: seq.prefix, padding: String(seq.padding), nextNumber: String(seq.nextNumber) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string[]>>({});
  const close = () => { setOpen(false); setError(null); setFe({}); setV({ prefix: seq.prefix, padding: String(seq.padding), nextNumber: String(seq.nextNumber) }); };
  const preview = `${v.prefix}${(v.nextNumber || "1").padStart(Number(v.padding) || 1, "0")}`;
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null); setFe({});
    try { await api(`/api/v1/document-sequences/${seq.id}`, { method: "PATCH", body: v }); setOpen(false); router.refresh(); }
    catch (err) { if (err instanceof ApiError) { setError(err.message); setFe(err.fieldErrors); } }
    finally { setBusy(false); }
  }
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>Edit</Button>
      <Dialog open={open} onClose={close} title={`Numbering — ${seq.label}`} size="sm" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form={`seq-${seq.id}`} type="submit" loading={busy}>Save</Button></>}>
        <form id={`seq-${seq.id}`} onSubmit={submit} className="space-y-4 text-left" noValidate>
          {error && <Alert tone="error">{error}</Alert>}
          <Field label="Prefix" htmlFor={`p-${seq.id}`} error={fe.prefix} required><Input id={`p-${seq.id}`} value={v.prefix} onChange={(e) => setV({ ...v, prefix: e.target.value })} /></Field>
          <Field label="Digits" htmlFor={`d-${seq.id}`} error={fe.padding} required><Input id={`d-${seq.id}`} type="number" min={1} max={12} value={v.padding} onChange={(e) => setV({ ...v, padding: e.target.value })} /></Field>
          <Field label="Next number" htmlFor={`n-${seq.id}`} error={fe.nextNumber} hint={`Cannot be lower than ${seq.nextNumber}`} required><Input id={`n-${seq.id}`} type="number" min={seq.nextNumber} value={v.nextNumber} onChange={(e) => setV({ ...v, nextNumber: e.target.value })} /></Field>
          <p className="text-sm">Preview: <span className="font-mono">{preview}</span></p>
        </form>
      </Dialog>
    </>
  );
}
