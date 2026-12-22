import Link from "next/link";
import { Download } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listQuery } from "@/server/http/handler";
import { listMessages, logFilters } from "@/server/modules/messaging/log";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { DateRange, FilterSelect } from "@/components/ui/filters";
import { formatDateTime } from "@/lib/dates";
import { EVENT_LABELS, LOG_ONLY_LABEL, MESSAGE_EVENTS } from "@/lib/messaging";
import { MessageStatusBadge, MessagingTabs } from "./tabs";
import { RetryButton } from "./retry-button";

export const metadata = { title: "Delivery log" };

/** Every SMS and e-mail the system queued (docs/PHASE5_STEP7_PLAN.md §7): messaging:VIEW; re-queue: messaging:CREATE. */
export default async function DeliveryLogPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("messaging");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = { ...listQuery.parse(params), ...logFilters.parse(params) };
  const { rows, total } = await listMessages(auth, q);
  const canRetry = can(auth, "messaging", "CREATE");
  const canRemind = canRetry && can(auth, "customers", "VIEW");
  const exportQs = new URLSearchParams(Object.entries({ event: q.event, channel: q.channel, status: q.status, batchId: q.batchId, from: q.from, to: q.to }).filter(([, v]) => v) as [string, string][]).toString();
  return (
    <>
      <PageHeader title="Delivery log" description="Every SMS and e-mail the system queued, newest first. SMS are log-only: they are recorded here and never sent."
        actions={<a href={`/api/v1/messaging/messages/export?${exportQs}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"><Download className="h-4 w-4" />CSV</a>} />
      <MessagingTabs active="log" canRemind={canRemind} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <FilterSelect name="event" label="Event" options={MESSAGE_EVENTS.map((e) => ({ value: e, label: EVENT_LABELS[e] }))} />
          <FilterSelect name="channel" label="Channel" options={[{ value: "SMS", label: "SMS" }, { value: "EMAIL", label: "E-mail" }]} />
          <FilterSelect name="status" label="Status" options={[{ value: "QUEUED", label: "Queued" }, { value: "SENDING", label: "Sending" }, { value: "SENT", label: "Sent" }, { value: "LOGGED", label: LOG_ONLY_LABEL }, { value: "FAILED", label: "Failed" }]} />
          <DateRange />
          {q.batchId && <Link href="/messaging" className="text-sm font-medium text-brand-700 hover:underline">One reminder batch shown — show all</Link>}
        </div>
        <Table>
          <THead><tr><Th>Queued</Th><Th>Event</Th><Th>Channel</Th><Th>Recipient</Th><Th>Status</Th><Th align="right">Attempts</Th><Th>Last error</Th><Th align="right">Actions</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={8}>No messages for these filters.</EmptyRow>}
            {rows.map((m) => (
              <tr key={m.id}>
                <Td className="whitespace-nowrap text-xs">{formatDateTime(m.createdAt)}</Td>
                <Td className="text-sm">{m.eventLabel}{m.batchNo && <span className="block font-mono text-xs text-zinc-500">{m.batchNo}</span>}</Td>
                <Td>{m.channel === "SMS" ? "SMS" : "E-mail"}</Td>
                <Td className="whitespace-nowrap font-mono text-xs">{m.recipient}</Td>
                <Td><MessageStatusBadge status={m.status} label={m.statusLabel} /></Td>
                <Td align="right">{m.attempts}</Td>
                <Td className="max-w-xs break-words text-xs text-zinc-600">{m.error ?? "—"}</Td>
                <Td align="right"><div className="flex items-center justify-end gap-2">
                  {canRetry && m.status === "FAILED" && <RetryButton id={m.id} />}
                  <Link href={`/messaging/messages/${m.id}`} className="text-sm font-medium text-brand-700 hover:underline">View</Link>
                </div></Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/messaging" />
      </Card>
    </>
  );
}
