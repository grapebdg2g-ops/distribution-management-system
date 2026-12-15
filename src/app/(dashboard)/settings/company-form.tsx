"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Boxes, Upload, Trash2 } from "lucide-react";
import { api, ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";

type C = { name: string; address: string; mobile: string; email: string; tinNo: string; hasLogo: boolean };

export function CompanyForm({ company, canEdit }: { company: C; canEdit: boolean }) {
  const router = useRouter();
  const [v, setV] = useState(company);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [logoV, setLogoV] = useState(0);
  const file = useRef<HTMLInputElement>(null);
  const set = (k: keyof C) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null); setErrors({});
    try {
      await api("/api/v1/settings/company", { method: "PATCH", body: { name: v.name, address: v.address, mobile: v.mobile, email: v.email, tinNo: v.tinNo } });
      setMsg({ tone: "success", text: "Company profile saved." });
      router.refresh();
    } catch (err) {
      if (err instanceof ApiError) { setMsg({ tone: "error", text: err.message }); setErrors(err.fieldErrors); }
    } finally { setBusy(false); }
  }

  async function upload(f: File) {
    setMsg(null);
    const form = new FormData();
    form.append("file", f);
    try {
      await api("/api/v1/settings/company/logo", { form });
      setV({ ...v, hasLogo: true }); setLogoV(Date.now());
      setMsg({ tone: "success", text: "Logo updated." });
      router.refresh();
    } catch (err) { setMsg({ tone: "error", text: (err as Error).message }); }
    if (file.current) file.current.value = "";
  }

  async function removeLogo() {
    try { await api("/api/v1/settings/company/logo", { method: "DELETE" }); setV({ ...v, hasLogo: false }); router.refresh(); }
    catch (err) { setMsg({ tone: "error", text: (err as Error).message }); }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader title="Company profile" />
        <CardBody>
          <form onSubmit={save} className="grid gap-4 md:grid-cols-2" noValidate>
            {msg && <Alert tone={msg.tone} className="md:col-span-2">{msg.text}</Alert>}
            <Field label="Company name" htmlFor="c-name" error={errors.name} required className="md:col-span-2"><Input id="c-name" value={v.name} onChange={set("name")} disabled={!canEdit} /></Field>
            <Field label="Address" htmlFor="c-address" error={errors.address} className="md:col-span-2"><Textarea id="c-address" rows={2} value={v.address} onChange={set("address")} disabled={!canEdit} /></Field>
            <Field label="Mobile number" htmlFor="c-mobile" error={errors.mobile}><Input id="c-mobile" value={v.mobile} onChange={set("mobile")} disabled={!canEdit} /></Field>
            <Field label="Email" htmlFor="c-email" error={errors.email}><Input id="c-email" type="email" value={v.email} onChange={set("email")} disabled={!canEdit} /></Field>
            <Field label="TIN" htmlFor="c-tin" error={errors.tinNo}><Input id="c-tin" value={v.tinNo} onChange={set("tinNo")} disabled={!canEdit} /></Field>
            <Field label="Currency" htmlFor="c-cur"><Input id="c-cur" value="Bangladeshi Taka (৳ BDT)" disabled /></Field>
            {canEdit && <div className="md:col-span-2 flex justify-end"><Button type="submit" loading={busy}>Save profile</Button></div>}
          </form>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Company logo" />
        <CardBody className="flex flex-col items-center gap-4">
          <div className="flex h-28 w-28 items-center justify-center overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50">
            {v.hasLogo
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={`/api/v1/settings/company/logo?v=${logoV}`} alt="Company logo" className="h-full w-full object-contain" />
              : <Boxes className="h-10 w-10 text-zinc-300" aria-hidden />}
          </div>
          <p className="text-center text-xs text-zinc-500">PNG, JPEG or WebP, up to 1 MB.</p>
          {canEdit && (
            <div className="flex gap-2">
              <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} aria-label="Logo file" />
              <Button variant="outline" size="sm" onClick={() => file.current?.click()}><Upload className="h-4 w-4" />Upload</Button>
              {v.hasLogo && <Button variant="ghost" size="sm" onClick={removeLogo}><Trash2 className="h-4 w-4" />Remove</Button>}
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
