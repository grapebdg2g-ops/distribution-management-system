"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { D, dec, formatBDT } from "@/lib/money";
import { todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { DateInput } from "@/components/ui/date-input";
import { Alert } from "@/components/ui/alert";
import { useSubmit } from "@/components/forms/use-submit";

export type VoucherAccount = { id: string; code: string; name: string; systemKey: string | null; isMoney: boolean; partyRequired: "customer" | "supplier" | null };
export type VoucherLineValue = { accountId: string; debit: string; credit: string; customerId: string; supplierId: string; memo: string };
export type VoucherFormValues = { type: "RECEIPT" | "PAYMENT" | "CONTRA" | "JOURNAL"; date: string; narration: string; reference: string; lines: VoucherLineValue[] };
type Opt = { id: string; name: string };

const JV_ONLY = new Set(["AR", "AP", "OPENING_EQUITY", "SALES_WHOLESALE", "SALES_RETAIL", "SALES_RETURNS", "SALES_DISCOUNT"]);
const TYPE_HELP: Record<VoucherFormValues["type"], string> = {
  RECEIPT: "Money received: debit one cash, bank or mobile account; credit where it came from. Customer collections are recorded under Sales → Collections.",
  PAYMENT: "Money paid: debit what it was for; credit one cash, bank or mobile account. Supplier payments are recorded under Purchases → Payments.",
  CONTRA: "Transfer between your own cash, bank and mobile accounts (e.g. cash deposited in the bank).",
  JOURNAL: "Adjustment with no money movement, or one that needs customer / supplier ledgers or Opening Balance Equity. Above the approval limit, or on 3900, another user must approve it.",
};
const blank = (): VoucherLineValue => ({ accountId: "", debit: "", credit: "", customerId: "", supplierId: "", memo: "" });
const amt = (s: string) => { try { return /^\d+(\.\d{1,2})?$/.test(s.trim()) ? dec(s.trim()) : new D(0); } catch { return new D(0); } };

/** Accounts a line may use for this voucher type (the server checks the same rules). */
function allowed(type: VoucherFormValues["type"], a: VoucherAccount) {
  if (type === "CONTRA") return a.isMoney;
  if (type === "JOURNAL") return true;
  return a.isMoney || !(a.systemKey && JV_ONLY.has(a.systemKey));
}

export function VoucherForm({ id, initial, accounts, customers, suppliers }: {
  id?: string; initial?: VoucherFormValues; accounts: VoucherAccount[]; customers: Opt[]; suppliers: Opt[];
}) {
  const router = useRouter();
  const [v, setV] = useState<VoucherFormValues>(initial ?? { type: "JOURNAL", date: todayISO(), narration: "", reference: "", lines: [blank(), blank()] });
  const s = useSubmit();
  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const options = accounts.filter((a) => allowed(v.type, a));
  const totals = useMemo(() => {
    const dr = v.lines.reduce((t, l) => t.plus(amt(l.debit)), new D(0));
    const cr = v.lines.reduce((t, l) => t.plus(amt(l.credit)), new D(0));
    return { dr, cr, diff: dr.minus(cr) };
  }, [v.lines]);
  const balanced = totals.diff.isZero() && totals.dr.gt(0);
  const setLine = (i: number, patch: Partial<VoucherLineValue>) => setV({ ...v, lines: v.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const err = (k: string) => s.fieldErrors[k];

  const body = () => ({
    type: v.type, date: v.date, narration: v.narration, reference: v.reference,
    lines: v.lines.filter((l) => l.accountId || l.debit || l.credit).map((l) => ({
      accountId: l.accountId, debit: l.debit || "0", credit: l.credit || "0", customerId: l.customerId || null, supplierId: l.supplierId || null, memo: l.memo || null,
    })),
  });
  const save = () => s.run(
    () => id ? api<{ id: string }>(`/api/v1/vouchers/${id}`, { method: "PATCH", body: body() }) : api<{ id: string }>("/api/v1/vouchers", { body: body() }),
    (r) => router.push(`/accounting/vouchers/${r?.id ?? id}`),
  );

  return (
    <form noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {s.error && <Alert tone="error">{s.error}</Alert>}
      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-4">
          <Field label="Voucher type" htmlFor="vf-type" error={err("type")} required>
            <Select id="vf-type" value={v.type} onChange={(e) => setV({ ...v, type: e.target.value as VoucherFormValues["type"] })}>
              <option value="RECEIPT">Receipt (RV)</option><option value="PAYMENT">Payment (PV)</option><option value="CONTRA">Contra (CV)</option><option value="JOURNAL">Journal (JV)</option>
            </Select>
          </Field>
          <Field label="Date" htmlFor="vf-date" error={err("date")} required><DateInput id="vf-date" max={todayISO()} value={v.date} onChange={(d) => setV({ ...v, date: d })} /></Field>
          <Field label="Reference" htmlFor="vf-ref" error={err("reference")} hint="Cheque, bill or transaction no."><Input id="vf-ref" value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
          <Field label="Narration" htmlFor="vf-nar" error={err("narration")} required className="sm:col-span-4"><Input id="vf-nar" value={v.narration} onChange={(e) => setV({ ...v, narration: e.target.value })} /></Field>
          <p className="text-xs text-zinc-500 sm:col-span-4">{TYPE_HELP[v.type]}</p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Lines" action={<Button type="button" variant="outline" size="sm" onClick={() => setV({ ...v, lines: [...v.lines, blank()] })} disabled={v.lines.length >= 100}><Plus className="h-4 w-4" />Add line</Button>} />
        {err("lines") && <Alert tone="error" className="m-3">{err("lines")?.join(", ")}</Alert>}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-50 text-left text-xs uppercase text-zinc-500">
              <tr><th className="px-3 py-2">Account</th><th className="px-3 py-2">Customer / supplier</th><th className="px-3 py-2">Memo</th><th className="w-36 px-3 py-2 text-right">Debit (৳)</th><th className="w-36 px-3 py-2 text-right">Credit (৳)</th><th className="w-10" /></tr>
            </thead>
            <tbody>
              {v.lines.map((l, i) => {
                const a = byId.get(l.accountId);
                const fieldErr = err(`lines.${i}.accountId`) ?? err(`lines.${i}.debit`) ?? err(`lines.${i}.credit`) ?? err(`lines.${i}.customerId`) ?? err(`lines.${i}.supplierId`);
                return (
                  <tr key={i} className="border-t border-zinc-100 align-top">
                    <td className="px-3 py-2">
                      <Select aria-label={`Line ${i + 1} account`} value={l.accountId} onChange={(e) => setLine(i, { accountId: e.target.value, customerId: "", supplierId: "" })}>
                        <option value="">Select account</option>
                        {options.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.name}</option>)}
                        {a && !allowed(v.type, a) && <option value={a.id}>{a.code} · {a.name} (not allowed here)</option>}
                      </Select>
                      {fieldErr && <p className="mt-1 text-xs text-red-600">{fieldErr.join(", ")}</p>}
                    </td>
                    <td className="px-3 py-2">
                      {a?.partyRequired === "customer" && (
                        <Select aria-label={`Line ${i + 1} customer`} value={l.customerId} onChange={(e) => setLine(i, { customerId: e.target.value })}>
                          <option value="">Select customer</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </Select>
                      )}
                      {a?.partyRequired === "supplier" && (
                        <Select aria-label={`Line ${i + 1} supplier`} value={l.supplierId} onChange={(e) => setLine(i, { supplierId: e.target.value })}>
                          <option value="">Select supplier</option>{suppliers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </Select>
                      )}
                    </td>
                    <td className="px-3 py-2"><Input aria-label={`Line ${i + 1} memo`} value={l.memo} onChange={(e) => setLine(i, { memo: e.target.value })} /></td>
                    <td className="px-3 py-2"><Input aria-label={`Line ${i + 1} debit`} inputMode="decimal" className="text-right" value={l.debit} onChange={(e) => setLine(i, { debit: e.target.value, credit: e.target.value ? "" : l.credit })} /></td>
                    <td className="px-3 py-2"><Input aria-label={`Line ${i + 1} credit`} inputMode="decimal" className="text-right" value={l.credit} onChange={(e) => setLine(i, { credit: e.target.value, debit: e.target.value ? "" : l.debit })} /></td>
                    <td className="px-1 py-2">
                      <Button type="button" variant="ghost" size="sm" aria-label={`Remove line ${i + 1}`} disabled={v.lines.length <= 2} onClick={() => setV({ ...v, lines: v.lines.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="border-t border-zinc-200 font-medium">
              <tr>
                <td className="px-3 py-2" colSpan={3}>
                  {balanced ? <span className="text-emerald-700">Balanced</span>
                    : <span className="text-amber-700">Difference: {formatBDT(totals.diff.abs())} {totals.diff.gt(0) ? "(more debit)" : totals.diff.lt(0) ? "(more credit)" : ""}</span>}
                </td>
                <td className="px-3 py-2 text-right">{formatBDT(totals.dr, { symbol: false })}</td>
                <td className="px-3 py-2 text-right">{formatBDT(totals.cr, { symbol: false })}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      </Card>

      <div className="flex items-center justify-end gap-2">
        <p className="mr-auto text-xs text-zinc-500">Saving keeps a draft. It reaches the books only when posted from the voucher page, and only once debits equal credits.</p>
        <Button type="button" variant="outline" onClick={() => router.back()}>Cancel</Button>
        <Button type="submit" loading={s.busy}>Save draft</Button>
      </div>
    </form>
  );
}
