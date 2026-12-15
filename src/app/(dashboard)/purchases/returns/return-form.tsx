"use client";
import { DateInput } from "@/components/ui/date-input";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { todayISO } from "@/lib/dates";
import { formatNumber } from "@/lib/money";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

type Line = { purchaseItemId: string; name: string; code: string; unit: string; allowDecimal: boolean; purchased: string; returnable: string; netUnit: string };

export function ReturnForm({ purchaseId, purchaseDate, lines, accounts }: { purchaseId: string; purchaseDate: string; lines: Line[]; accounts: { id: string; name: string }[] }) {
  const router = useRouter();
  const [qty, setQty] = useState<Record<string, string>>({});
  const [v, setV] = useState({ date: todayISO(), reason: "", refundAccountId: "" });
  const s = useSubmit();
  const chosen = lines.filter((l) => Number(qty[l.purchaseItemId] || 0) > 0);
  const estimate = chosen.reduce((a, l) => a + Number(qty[l.purchaseItemId]) * Number(l.netUnit), 0);
  return (
    <form noValidate className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      void s.run(
        () => api<{ id: string }>("/api/v1/purchase-returns", { body: { purchaseId, ...v, refundAccountId: v.refundAccountId || null, items: chosen.map((l) => ({ purchaseItemId: l.purchaseItemId, qty: qty[l.purchaseItemId] })) }, idempotent: true }),
        (r) => router.push(`/purchases/returns/${r.id}`),
      );
    }}>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <Card>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500"><tr><th className="px-3 py-2 text-left">Product</th><th className="px-3 py-2 text-right">Purchased</th><th className="px-3 py-2 text-right">Can return</th><th className="px-3 py-2 text-right">Return qty</th></tr></thead>
            <tbody className="divide-y divide-zinc-100">
              {lines.map((l) => (
                <tr key={l.purchaseItemId}>
                  <td className="px-3 py-2"><span className="font-medium">{l.name}</span> <span className="text-xs text-zinc-500">{l.code}</span></td>
                  <td className="px-3 py-2 text-right">{formatNumber(l.purchased, l.allowDecimal ? 3 : 0)} {l.unit}</td>
                  <td className="px-3 py-2 text-right">{formatNumber(l.returnable, l.allowDecimal ? 3 : 0)} {l.unit}</td>
                  <td className="px-3 py-2"><Input aria-label={`Return quantity of ${l.name}`} className="ml-auto w-28 text-right" inputMode="decimal" disabled={Number(l.returnable) <= 0} value={qty[l.purchaseItemId] ?? ""} placeholder="0" onChange={(e) => setQty({ ...qty, [l.purchaseItemId]: e.target.value })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-3">
          <Field label="Return date" htmlFor="rf-date" error={s.fieldErrors.date} required><DateInput id="rf-date" min={purchaseDate} max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
          <Field label="Settlement" htmlFor="rf-acc" error={s.fieldErrors.refundAccountId} hint="Credit reduces what you owe this supplier">
            <Select id="rf-acc" value={v.refundAccountId} onChange={(e) => setV({ ...v, refundAccountId: e.target.value })}>
              <option value="">Credit on supplier account</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>Refund received into {a.name}</option>)}
            </Select>
          </Field>
          <div className="text-sm text-zinc-600 sm:pt-6">Estimated credit: <span className="font-semibold text-zinc-900">৳ {formatNumber(String(estimate), 2)}</span></div>
          <Field label="Reason" htmlFor="rf-reason" error={s.fieldErrors.reason} required className="sm:col-span-3"><Textarea id="rf-reason" rows={2} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>
        </CardBody>
      </Card>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => router.back()}>Cancel</Button>
        <Button type="submit" loading={s.busy} disabled={!chosen.length}>Save return as draft</Button>
      </div>
    </form>
  );
}
