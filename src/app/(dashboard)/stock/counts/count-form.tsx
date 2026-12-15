"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, Save, Send } from "lucide-react";
import { api } from "@/lib/api-client";
import { todayISO } from "@/lib/dates";
import { formatNumber } from "@/lib/money";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { DateInput } from "@/components/ui/date-input";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";
import { BackdatedRetry } from "@/components/forms/backdated-retry";

export function NewCountForm({ categories }: { categories: { id: string; name: string }[] }) {
  const router = useRouter();
  const [v, setV] = useState({ date: todayISO(), categoryId: "", note: "" });
  const s = useSubmit();
  return (
    <form noValidate className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      void s.run(() => api<{ id: string }>("/api/v1/stock-counts", { body: { ...v, categoryId: v.categoryId || null }, idempotent: true }), (r) => router.push(`/stock/counts/${r.id}`));
    }}>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <Card><CardBody className="grid gap-4 sm:grid-cols-3">
        <Field label="Count date" htmlFor="cn-date" error={s.fieldErrors.date} required><DateInput id="cn-date" max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
        <Field label="Products" htmlFor="cn-cat" error={s.fieldErrors.categoryId} className="sm:col-span-2">
          <Select id="cn-cat" value={v.categoryId} onChange={(e) => setV({ ...v, categoryId: e.target.value })}>
            <option value="">All active products</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Note" htmlFor="cn-note" error={s.fieldErrors.note} className="sm:col-span-3"><Textarea id="cn-note" rows={2} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
      </CardBody></Card>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => router.back()}>Cancel</Button>
        <Button type="submit" loading={s.busy}>Create count sheet</Button>
      </div>
    </form>
  );
}

type Line = { productId: string; code: string; name: string; unit: string; allowDecimal: boolean; systemQty: string; countedQty: string; currentQty: string; moved: boolean };

/** Enter counted quantities, save, take the system quantities again, or submit the differences for approval. */
export function CountSheet({ id, lines, note: initialNote, editable }: { id: string; lines: Line[]; note: string; editable: boolean }) {
  const router = useRouter();
  const [counted, setCounted] = useState<Record<string, string>>(Object.fromEntries(lines.map((l) => [l.productId, l.countedQty])));
  const [note, setNote] = useState(initialNote);
  const [filter, setFilter] = useState("");
  const save = useSubmit();
  const submit = useSubmit();
  const refresh = useSubmit();
  const dirty = lines.some((l) => counted[l.productId] !== l.countedQty) || note !== initialNote;
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? lines.filter((l) => l.name.toLowerCase().includes(f) || l.code.toLowerCase().includes(f)) : lines;
  }, [lines, filter]);
  const diffs = lines.filter((l) => Number(counted[l.productId]) !== Number(l.systemQty)).length;
  const body = () => ({ note, items: lines.map((l) => ({ productId: l.productId, countedQty: counted[l.productId] ?? "" })) });
  const doSubmit = (useTodayDate = false) => void submit.run(async () => {
    if (dirty) await api(`/api/v1/stock-counts/${id}`, { method: "PATCH", body: body() });
    return api(`/api/v1/stock-counts/${id}/submit`, { body: { useTodayDate }, idempotent: true });
  });
  const moved = lines.filter((l) => l.moved).length;
  return (
    <div className="space-y-4">
      {[save, submit, refresh].map((x, i) => x.error && <Alert key={i} tone="error">{x.error}</Alert>)}
      <BackdatedRetry details={submit.details} busy={submit.busy} onRetry={() => doSubmit(true)} />
      {editable && moved > 0 && <Alert tone="warning">Stock of {moved} product(s) has moved since the system quantities were taken. If you counted after that, take the system quantities again before submitting.</Alert>}
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3 print:hidden">
          <Input aria-label="Filter products" placeholder="Filter by name or code" className="max-w-xs" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <span className="text-sm text-zinc-500">{diffs} difference(s)</span>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500"><tr><th className="px-3 py-2 text-left">Product</th><th className="px-3 py-2 text-right">System qty</th><th className="px-3 py-2 text-right">Counted</th><th className="px-3 py-2 text-right">Difference</th></tr></thead>
            <tbody className="divide-y divide-zinc-100">
              {shown.map((l) => {
                const c = counted[l.productId] ?? "";
                const d = Number(c) - Number(l.systemQty);
                const dp = l.allowDecimal ? 3 : 0;
                return (
                  <tr key={l.productId}>
                    <td className="px-3 py-2"><span className="font-medium">{l.name}</span> <span className="text-xs text-zinc-500">{l.code}</span>{editable && l.moved && <div className="text-xs text-amber-700">now {formatNumber(l.currentQty, dp)} in the system</div>}</td>
                    <td className="px-3 py-2 text-right">{formatNumber(l.systemQty, dp)} {l.unit}</td>
                    <td className="px-3 py-2 text-right">
                      {editable
                        ? <Input aria-label={`Counted quantity of ${l.name}`} className="ml-auto w-28 text-right" inputMode="decimal" value={c} onChange={(e) => setCounted({ ...counted, [l.productId]: e.target.value })} />
                        : formatNumber(c, dp)}
                    </td>
                    <td className={`px-3 py-2 text-right ${d > 0 ? "text-emerald-700" : d < 0 ? "text-red-600" : "text-zinc-400"}`}>{Number.isFinite(d) ? `${d > 0 ? "+" : ""}${formatNumber(String(d), dp)}` : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
      {editable && (
        <Card><CardBody className="space-y-3">
          <Field label="Note" htmlFor={`cs-note-${id}`} error={save.fieldErrors.note}><Textarea id={`cs-note-${id}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" loading={refresh.busy} onClick={() => void refresh.run(() => api(`/api/v1/stock-counts/${id}/refresh`, { method: "POST", idempotent: true }))}><RefreshCw className="h-4 w-4" />Take system quantities again</Button>
            <Button variant="outline" loading={save.busy} disabled={!dirty} onClick={() => void save.run(() => api(`/api/v1/stock-counts/${id}`, { method: "PATCH", body: body() }), () => router.refresh())}><Save className="h-4 w-4" />Save counts</Button>
            <Button loading={submit.busy} onClick={() => doSubmit()}><Send className="h-4 w-4" />{diffs ? "Submit differences for approval" : "Close count (no differences)"}</Button>
          </div>
        </CardBody></Card>
      )}
    </div>
  );
}
