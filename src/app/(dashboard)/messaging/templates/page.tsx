import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listTemplates } from "@/server/modules/messaging/templates";
import { messagingStatus } from "@/server/modules/messaging/config";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { formatDateTime } from "@/lib/dates";
import { EVENT_PLACEHOLDERS, type MessageEventName } from "@/lib/messaging";
import { MessagingTabs } from "../tabs";
import { TemplateDialog } from "./template-dialog";

export const metadata = { title: "Message templates" };

/** One template per event and channel (docs/PHASE5_STEP7_PLAN.md §5): messaging:VIEW to see, messaging:EDIT to change. */
export default async function TemplatesPage() {
  const { auth, allowed } = await pageAccess("messaging");
  if (!allowed) return <AccessDenied />;
  const rows = await listTemplates();
  const canEdit = can(auth, "messaging", "EDIT");
  const status = messagingStatus();
  return (
    <>
      <PageHeader title="Message templates" description="The text of each SMS and e-mail. Placeholders in {{double braces}} are filled when a message is queued; only the placeholders listed for an event can be used." />
      <MessagingTabs active="templates" canRemind={can(auth, "messaging", "CREATE") && can(auth, "customers", "VIEW")} />
      <Alert tone="info" className="mb-4">SMS are log-only: no SMS provider is approved, so SMS are recorded in the delivery log and never sent. E-mail is {status.email === "configured" ? "configured" : status.email === "invalid" ? "misconfigured on the server" : "not configured on the server, so no e-mail is queued"}.</Alert>
      <div className="grid gap-4 lg:grid-cols-2">
        {rows.map((t) => (
          <Card key={t.id}>
            <CardHeader
              title={<span className="flex items-center gap-2">{t.eventLabel}<Badge tone="brand">{t.channel === "SMS" ? "SMS" : "E-mail"}</Badge>{!t.isActive && <Badge tone="gray">off</Badge>}</span>}
              action={canEdit ? <TemplateDialog template={{ id: t.id, event: t.event, eventLabel: t.eventLabel, channel: t.channel, subject: t.subject ?? "", body: t.body, isActive: t.isActive }} /> : undefined}
            />
            <CardBody className="space-y-2 text-sm">
              {t.channel === "EMAIL" && <p><span className="text-zinc-500">Subject:</span> {t.subject}</p>}
              <p className="whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 font-mono text-xs text-zinc-800">{t.body}</p>
              <p className="text-xs text-zinc-500">Placeholders: {EVENT_PLACEHOLDERS[t.event as MessageEventName].map((p) => `{{${p}}}`).join(" ")}</p>
              <p className="text-xs text-zinc-500">{t.updatedBy ? `Last changed by ${t.updatedBy}, ${formatDateTime(t.updatedAt)}` : "Default text"}</p>
            </CardBody>
          </Card>
        ))}
      </div>
    </>
  );
}
