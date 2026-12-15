"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { todayISO } from "@/lib/dates";
import { formatNumber } from "@/lib/money";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { DateInput } from "@/components/ui/date-input";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

type Line = { saleItemId: string; name: string; code: string; unit: string; allowDecimal: boolean; sold: string; returned: string; returnable: string; netUnit: string };

export function SalesReturnForm({ saleId, saleDate, walkIn, lines, accounts }: { saleId: string; saleDate: string; walkIn: boolean; lines: Line[]; accounts: { id: string; name: string }[] }) {
  const router = useRouter();
  const [qty, setQty] = useState<Record<string, string>>({});
  const [v, setV] = useState({ date: todayISO(), reason: "", refundAccountId: walkIn ? (accounts[0]?.id ?? "") : "", restock: "yes" });
  const s = useSubmit();
  const chosen = lines.filter((l) => Number(qty[l.saleItemId] || 0) > 0);
  const estimate = chosen.reduce((a, l) => a + Number(qty[l.saleItemId]) * Number(l.netUnit), 0);
  const dp = (l: Line) => (l.allowDecimal ? 3 : 0);
  return (
    <form noValidate className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      void s.run(
        () => api<{ id: string }>("/api/v1/sales-returns", {
          body: { saleId, date: v.date, reason: v.reason || null, restock: v.restock === "yes", refundAccountId: v.refundAccountId || null, items: chosen.map((l) => ({ saleItemId: l.saleItemId, qty: qty[l.saleItemId] })) },
          idempotent: true,
        }),
        (r) => router.push(`/sales/returns/${r.id}`),
      );
    }}>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <Card>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500"><tr><th className="px-3 py-2 text-left">Product</th><th className="px-3 py-2 text-right">Sold</th><th className="px-3 py-2 text-right">Already returned</th><th className="px-3 py-2 text-right">Can return</th><th className="px-3 py-2 text-right">Net price</th><th className="px-3 py-2 text-right">Return qty</th></tr></thead>
            <tbody className="divide-y divide-zinc-100">
              {lines.map((l) => (
                <tr key={l.saleItemId}>
                  <td className="px-3 py-2"><span className="font-medium">{l.name}</span> <span className="text-xs text-zinc-500">{l.code}</span></td>
                  <td className="px-3 py-2 text-right">{formatNumber(l.sold, dp(l))} {l.unit}</td>
                  <td className="px-3 py-2 text-right">{formatNumber(l.returned, dp(l))}</td>
                  <td className="px-3 py-2 text-right">{formatNumber(l.returnable, dp(l))} {l.unit}</td>
                  <td className="px-3 py-2 text-right">{formatNumber(l.netUnit, 2)}</td>
                  <td className="px-3 py-2"><Input aria-label={`Return quantity of ${l.name}`} className="ml-auto w-28 text-right" inputMode="decimal" disabled={Number(l.returnable) <= 0} value={qty[l.saleItemId] ?? ""} placeholder="0" onChange={(e) => setQty({ ...qty, [l.saleItemId]: e.target.value })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-3">
          <Field label="Return date" htmlFor="sr-date" error={s.fieldErrors.date} required><DateInput id="sr-date" min={saleDate} max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
          <Field label="Condition of goods" htmlFor="sr-restock" error={s.fieldErrors.restock}>
            <Select id="sr-restock" value={v.restock} onChange={(e) => setV({ ...v, restock: e.target.value })}>
              <option value="yes">Good: put back into stock</option>
              <option value="no">Damaged: write off, not restocked</option>
            </Select>
          </Field>
          <Field label="Settlement" htmlFor="sr-acc" error={s.fieldErrors.refundAccountId} required={walkIn}
            hint={walkIn ? "Walk-in returns are always refunded in cash or bank" : "Credit reduces what the customer owes"}>
            <Select id="sr-acc" value={v.refundAccountId} onChange={(e) => setV({ ...v, refundAccountId: e.target.value })}>
              {!walkIn && <option value="">Credit on customer account</option>}
              {walkIn && !accounts.length && <option value="">No active money account</option>}
              {accounts.map((a) => <option key={a.id} value={a.id}>Refund paid from {a.name}</option>)}
            </Select>
          </Field>
          <Field label="Reason" htmlFor="sr-reason" error={s.fieldErrors.reason} className="sm:col-span-2"><Textarea id="sr-reason" rows={2} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>
          <div className="text-sm text-zinc-600 sm:pt-6">Estimated credit: <span className="font-semibold text-zinc-900">৳ {formatNumber(String(estimate), 2)}</span><p className="text-xs text-zinc-500">The exact amount is worked out when the return is saved.</p></div>
        </CardBody>
      </Card>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => router.back()}>Cancel</Button>
        <Button type="submit" loading={s.busy} disabled={!chosen.length}>Save return as draft</Button>
      </div>
    </form>
  );
}
