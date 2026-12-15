"use client";
import { DateInput } from "@/components/ui/date-input";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { api, ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";

export function CreateFinancialYear() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ name: "", startDate: "", endDate: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string[]>>({});
  const close = () => { setOpen(false); setError(null); setFe({}); };
  const onStart = (s: string) => {
    // Suggest a 12-month year and a name like "FY 2027-28".
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const d = new Date(`${s}T00:00:00Z`);
      d.setUTCFullYear(d.getUTCFullYear() + 1); d.setUTCDate(d.getUTCDate() - 1);
      const e = d.toISOString().slice(0, 10);
      setV({ startDate: s, endDate: e, name: v.name || `FY ${s.slice(0, 4)}-${e.slice(2, 4)}` });
    } else setV({ ...v, startDate: s });
  };
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null); setFe({});
    try { await api("/api/v1/financial-years", { body: v }); close(); setV({ name: "", startDate: "", endDate: "" }); router.refresh(); }
    catch (err) { if (err instanceof ApiError) { setError(err.message); setFe(err.fieldErrors); } }
    finally { setBusy(false); }
  }
  return (
    <>
      <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New financial year</Button>
      <Dialog open={open} onClose={close} title="New financial year" size="sm" footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button form="fy-form" type="submit" loading={busy}>Create</Button></>}>
        <form id="fy-form" onSubmit={submit} className="space-y-4" noValidate>
          {error && <Alert tone="error">{error}</Alert>}
          <Field label="Start date" htmlFor="fy-start" error={fe.startDate} required><DateInput id="fy-start" value={v.startDate} onChange={(d) => onStart(d)} /></Field>
          <Field label="End date" htmlFor="fy-end" error={fe.endDate} required><DateInput id="fy-end" value={v.endDate} onChange={(d) => setV({ ...v, endDate: d })} /></Field>
          <Field label="Name" htmlFor="fy-name" error={fe.name} required><Input id="fy-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
          <p className="text-xs text-zinc-500">Document number sequences (INV, PUR, MR …) are created automatically for the new year.</p>
        </form>
      </Dialog>
    </>
  );
}

export function SetCurrentButton({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <span>
      <Button variant="outline" size="sm" loading={busy} onClick={async () => {
        setBusy(true); setErr(null);
        try { await api(`/api/v1/financial-years/${id}/current`, { method: "POST" }); router.refresh(); }
        catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
      }} aria-label={`Make ${name} current`}>Make current</Button>
      {err && <span className="block text-xs text-red-600">{err}</span>}
    </span>
  );
}
