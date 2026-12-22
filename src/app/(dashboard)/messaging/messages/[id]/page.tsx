import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { getMessage } from "@/server/modules/messaging/log";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates";
import { MessageStatusBadge, MessagingTabs } from "../../tabs";
import { RetryButton } from "../../retry-button";

export const metadata = { title: "Message" };

export default async function MessagePage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("messaging");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const m = await getMessage(auth, id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const canRetry = can(auth, "messaging", "CREATE");
  const canRemind = canRetry && can(auth, "customers", "VIEW");
  const facts: [string, React.ReactNode][] = [
    ["Status", <MessageStatusBadge key="s" status={m.status} label={m.statusLabel} />],
    ["Recipient", <span key="r" className="font-mono">{m.recipient}</span>],
    ["Queued", formatDateTime(m.createdAt)],
    ...(m.batchId ? [["Reminder batch", canRemind ? <Link key="b" href={`/messaging/reminders/${m.batchId}`} className="font-medium text-brand-700 hover:underline">{m.batchNo}</Link> : m.batchNo] as [string, React.ReactNode]] : []),
    ["Attempts", `${m.attempts} of ${m.attemptLimit}`],
    ...(m.nextAttemptAt ? [["Next attempt", `from ${formatDateTime(m.nextAttemptAt)}`] as [string, React.ReactNode]] : []),
    ...(m.sentAt ? [[m.statusLabel === "Sent" ? "Sent" : "Logged", formatDateTime(m.sentAt)] as [string, React.ReactNode]] : []),
    ...(m.error ? [["Last error", m.error] as [string, React.ReactNode]] : []),
  ];
  return (
    <>
      <PageHeader title={`${m.eventLabel} — ${m.channel === "SMS" ? "SMS" : "e-mail"}`} actions={canRetry && m.status === "FAILED" ? <RetryButton id={m.id} /> : undefined} />
      <MessagingTabs active="log" canRemind={canRemind} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Delivery" />
          <CardBody><dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
            {facts.map(([k, v]) => <div key={k} className="contents"><dt className="text-zinc-500">{k}</dt><dd className="break-words text-zinc-900">{v}</dd></div>)}
          </dl></CardBody>
        </Card>
        <Card>
          <CardHeader title="Text" />
          <CardBody className="space-y-2 text-sm">
            {m.subject && <p><span className="text-zinc-500">Subject:</span> {m.subject}</p>}
            <p className="whitespace-pre-wrap break-words rounded-lg bg-zinc-50 p-3 text-zinc-800" data-testid="message-body">{m.body}</p>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
