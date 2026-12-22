"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { formatBDT } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { useSubmit } from "@/components/forms/use-submit";

type Option = { value: string; label: string };
type Line = { customerId: string; code: string; name: string; due: string; oldestDueDate: string; overdueDays: number; channel: "SMS" | "EMAIL"; status: "send" | "skip"; reason: string | null };
type Preview = { filters: { overdueDays: number }; repeatDays: number; lines: Line[]; send: number; skip: number; limit: number };

/** Filters → preview → queue. The preview is dropped when a filter changes, so what is confirmed is what was shown. */
export function ReminderForm({ areas, reps, defaultDays, emailReady }: { areas: Option[]; reps: Option[]; defaultDays: number; emailReady: boolean }) {
  const router = useRouter();
  const s = useSubmit();
  const [f, setF] = useState({ sms: true, email: false, areaId: "", repId: "", overdueDays: String(defaultDays), minDue: "" });
  const [shown, setShown] = useState<{ body: object; preview: Preview } | null>(null);
  const set = (patch: Partial<typeof f>) => { setF((o) => ({ ...o, ...patch })); setShown(null); };
  const body = {
    channels: [...(f.sms ? ["SMS"] : []), ...(f.email ? ["EMAIL"] : [])], areaId: f.areaId, repId: f.repId, minDue: f.minDue,
    ...(f.overdueDays.trim() ? { overdueDays: f.overdueDays.trim() } : {}),
  };
  const p = shown?.preview;
  const customers = p ? new Set(p.lines.map((l) => l.customerId)).size : 0;
  const tooMany = !!p && customers > p.limit;
  return (
    <>
      <Card>
        <CardHeader title="New reminder" />
        <CardBody>
          <form noValidate className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(e) => {
            e.preventDefault();
            void s.run(() => api<Preview>("/api/v1/messaging/reminders/preview", { body }), (preview) => setShown({ body, preview }));
          }}>
            {s.error && <Alert tone="error" className="sm:col-span-2 lg:col-span-4">{s.error}</Alert>}
            <Field label="Area" htmlFor="rem-area"><Select id="rem-area" value={f.areaId} onChange={(e) => set({ areaId: e.target.value })}><option value="">All areas</option>{areas.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select></Field>
            <Field label="SR / DSR" htmlFor="rem-rep"><Select id="rem-rep" value={f.repId} onChange={(e) => set({ repId: e.target.value })}><option value="">All</option>{reps.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select></Field>
            <Field label="Overdue by at least (days)" htmlFor="rem-days" error={s.fieldErrors.overdueDays} hint={`Blank = ${defaultDays}, from the settings`}><Input id="rem-days" inputMode="numeric" value={f.overdueDays} onChange={(e) => set({ overdueDays: e.target.value })} /></Field>
            <Field label="Minimum due (৳)" htmlFor="rem-min" error={s.fieldErrors.minDue}><Input id="rem-min" inputMode="decimal" value={f.minDue} onChange={(e) => set({ minDue: e.target.value })} /></Field>
            <fieldset className="sm:col-span-2 lg:col-span-3">
              <legend className="text-sm font-medium text-zinc-700">Send by</legend>
              <div className="mt-2 flex flex-wrap gap-6 text-sm text-zinc-700">
                <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-brand-700" checked={f.sms} onChange={(e) => set({ sms: e.target.checked })} />SMS (log-only)</label>
                <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-brand-700" checked={f.email} onChange={(e) => set({ email: e.target.checked })} />E-mail{emailReady ? "" : " (not configured)"}</label>
              </div>
              {s.fieldErrors.channels && <p className="mt-1 text-xs text-red-600">{s.fieldErrors.channels[0]}</p>}
            </fieldset>
            <div className="flex items-end justify-end"><Button type="submit" variant={shown ? "outline" : "primary"} loading={s.busy}>Preview</Button></div>
          </form>
        </CardBody>
      </Card>
      {shown && p && (
        <Card className="mt-4">
          <CardHeader title={`Preview: ${p.send} to queue, ${p.skip} skipped`} action={p.send > 0 && !tooMany ? (
            <ConfirmAction label={`Queue ${p.send} message${p.send === 1 ? "" : "s"}`} title="Queue these reminders?" confirmLabel="Queue reminders" variant="primary"
              path="/api/v1/messaging/reminders" body={shown.body} onDone={(r) => router.push(`/messaging/reminders/${(r as { id: string }).id}`)}
              message="Balances and skip reasons are checked again when you confirm, so the batch can differ slightly from this preview. SMS are recorded in the delivery log and not sent." />
          ) : undefined} />
          {tooMany && <div className="p-4 pb-0"><Alert tone="error">At most {p.limit} customers fit in one batch and this selection has {customers}. Narrow the filters and preview again.</Alert></div>}
          <Table>
            <THead><tr><Th>Customer</Th><Th align="right">Due (৳)</Th><Th>Oldest due date</Th><Th align="right">Overdue days</Th><Th>Channel</Th><Th>Result</Th></tr></THead>
            <TBody>
              {p.lines.length === 0 && <EmptyRow colSpan={6}>No customer is overdue by {p.filters.overdueDays} days or more for these filters.</EmptyRow>}
              {p.lines.map((l) => (
                <tr key={`${l.customerId}:${l.channel}`}>
                  <Td>{l.name}<span className="block font-mono text-xs text-zinc-500">{l.code}</span></Td>
                  <Td align="right">{formatBDT(l.due, { symbol: false })}</Td>
                  <Td>{formatDate(l.oldestDueDate)}</Td>
                  <Td align="right">{l.overdueDays}</Td>
                  <Td>{l.channel === "SMS" ? "SMS" : "E-mail"}</Td>
                  <Td>{l.status === "send" ? <Badge tone="green">will be queued</Badge> : <Badge tone="gray">skipped: {l.reason === "reminded recently" ? `reminded within ${p.repeatDays} days` : l.reason}</Badge>}</Td>
                </tr>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
    </>
  );
}
