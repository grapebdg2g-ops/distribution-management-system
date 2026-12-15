"use client";
import { DateInput } from "@/components/ui/date-input";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Upload } from "lucide-react";
import { api } from "@/lib/api-client";
import { IMPORT_SPECS, IMPORT_TYPES, type ImportTypeKey } from "@/lib/imports";
import { todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

export function UploadForm({ defaultDate }: { defaultDate: string }) {
  const router = useRouter();
  const [type, setType] = useState<ImportTypeKey>("PRODUCTS");
  const [date, setDate] = useState(defaultDate);
  const [file, setFile] = useState<File | null>(null);
  const s = useSubmit();
  const spec = IMPORT_SPECS[type];
  return (
    <div className="grid gap-4 lg:grid-cols-5">
      <Card className="lg:col-span-2">
        <CardHeader title="Upload a file" />
        <CardBody>
          <form noValidate className="space-y-4" onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData();
            form.set("type", type);
            if (spec.needsDate) form.set("date", date);
            if (file) form.set("file", file);
            void s.run(() => api<{ id: string }>("/api/v1/imports", { form }), (r) => router.push(`/products/import/${r.id}`));
          }}>
            {s.error && <Alert tone="error">{s.error}</Alert>}
            <Field label="What are you importing?" htmlFor="imp-type" required>
              <Select id="imp-type" value={type} onChange={(e) => setType(e.target.value as ImportTypeKey)}>
                {IMPORT_TYPES.map((t) => <option key={t} value={t}>{IMPORT_SPECS[t].label}</option>)}
              </Select>
            </Field>
            {spec.needsDate && (
              <Field label="Opening date" htmlFor="imp-date" error={s.fieldErrors.date} required hint="Balances are posted to the books on this date (your go-live date)">
                <DateInput id="imp-date" max={todayISO()} value={date} onChange={(d) => setDate(d)} />
              </Field>
            )}
            <Field label="File (.xlsx or .csv, max 5 MB, 5,000 rows)" htmlFor="imp-file" error={s.fieldErrors.file} required>
              <Input id="imp-file" type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" loading={s.busy} disabled={!file}><Upload className="h-4 w-4" />Check file</Button>
              <a href={`/api/v1/imports/templates/${type}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"><Download className="h-4 w-4" />Template</a>
            </div>
            <p className="text-xs text-zinc-500">Nothing is saved yet: the file is checked and you see a preview with every problem before you import.</p>
          </form>
        </CardBody>
      </Card>
      <Card className="lg:col-span-3">
        <CardHeader title={`Columns: ${spec.label}`} />
        <CardBody>
          <p className="mb-3 text-sm text-zinc-600">{spec.description}</p>
          <table className="min-w-full text-sm">
            <thead className="text-xs uppercase text-zinc-500"><tr><th className="py-1 text-left">Column</th><th className="py-1 text-left">Notes</th><th className="py-1 text-left">Example</th></tr></thead>
            <tbody className="divide-y divide-zinc-100">
              {spec.columns.map((c) => (
                <tr key={c.key}><td className="py-1.5 font-medium">{c.header}{c.required && <span className="text-red-600"> *</span>}</td><td className="py-1.5 text-zinc-600">{c.hint}</td><td className="py-1.5 font-mono text-xs text-zinc-500">{c.example}</td></tr>
              ))}
            </tbody>
          </table>
        </CardBody>
      </Card>
    </div>
  );
}
