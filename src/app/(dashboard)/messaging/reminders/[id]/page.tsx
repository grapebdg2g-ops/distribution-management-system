import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { getBatch } from "@/server/modules/messaging/reminders";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/dates";
import { formatBDT } from "@/lib/money";
import { MessageStatusBadge, MessagingTabs } from "../../tabs";

export const metadata = { title: "Reminder batch" };

const channel = (c: string) => (c === "SMS" ? "SMS" : "E-mail");
function Customer({ c }: { c: { id: string; code: string; name: string } | null }) {
  return c ? <><Link href={`/customers/${c.id}`} className="hover:text-brand-700 hover:underline">{c.name}</Link><span className="block font-mono text-xs text-zinc-500">{c.code}</span></> : <>—</>;
}

export default async function BatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("messaging", "CREATE");
  if (!allowed || !can(auth, "customers", "VIEW")) return <AccessDenied />;
  const { id } = await params;
  const b = await getBatch(auth, id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const canLog = can(auth, "messaging", "VIEW");
  const chosen = [b.filters.area && `area ${b.filters.area}`, b.filters.rep && `SR / DSR ${b.filters.rep}`, `overdue by ${b.filters.overdueDays} days or more`, b.filters.minDue && `due at least ${formatBDT(b.filters.minDue)}`].filter(Boolean).join(", ");
  return (
    <>
      <PageHeader title={`Reminder batch ${b.batchNo}`} description={`Queued ${formatDateTime(b.createdAt)} by ${b.createdBy}. Customers chosen: ${chosen}.`}
        actions={canLog ? <Link href={`/messaging?batchId=${b.id}`} className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">Show in delivery log</Link> : undefined} />
      <MessagingTabs active="reminders" canRemind />
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title={`Queued (${b.queuedCount})`} />
          <Table>
            <THead><tr><Th>Customer</Th><Th>Channel</Th><Th>Recipient</Th><Th>Status</Th></tr></THead>
            <TBody>{b.messages.map((m) => (
              <tr key={m.id}><Td><Customer c={m.customer} /></Td><Td>{channel(m.channel)}</Td><Td className="font-mono text-xs">{m.recipient}</Td>
                <Td>{canLog ? <Link href={`/messaging/messages/${m.id}`}><MessageStatusBadge status={m.status} label={m.statusLabel} /></Link> : <MessageStatusBadge status={m.status} label={m.statusLabel} />}</Td></tr>
            ))}</TBody>
          </Table>
        </Card>
        <Card>
          <CardHeader title={`Skipped (${b.skippedCount})`} />
          <Table>
            <THead><tr><Th>Customer</Th><Th>Channel</Th><Th>Reason</Th></tr></THead>
            <TBody>
              {b.skipped.length === 0 && <EmptyRow colSpan={3}>No customer was skipped.</EmptyRow>}
              {b.skipped.map((s, i) => <tr key={i}><Td><Customer c={s.customer} /></Td><Td>{channel(s.channel)}</Td><Td>{s.reason}</Td></tr>)}
            </TBody>
          </Table>
        </Card>
      </div>
    </>
  );
}
