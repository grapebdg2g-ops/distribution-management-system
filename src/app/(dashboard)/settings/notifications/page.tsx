import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { settingsView } from "@/server/modules/settings/view";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { messagingStatus } from "@/server/modules/messaging/config";
import { SettingsForm } from "@/components/forms/settings-form";

export const metadata = { title: "Notification settings" };

export default async function Page() {
  const { auth, allowed } = await pageAccess("settings");
  if (!allowed) return <AccessDenied />;
  const { defs, values } = await settingsView(["NOTIFICATION"]);
  const status = messagingStatus();
  return (
    <>
      <PageHeader title="Notification settings" description="In-app notices, and the SMS and e-mail messages the system queues. Mail server details are set in the server's environment, never here." />
      <Card className="mb-4">
        <CardHeader title="Channels" />
        <CardBody className="grid gap-4 text-sm md:grid-cols-2">
          <div>
            <p className="flex items-center gap-2 font-medium text-zinc-800">E-mail <Badge tone={status.email === "configured" ? "green" : status.email === "invalid" ? "red" : "gray"}>{status.email === "invalid" ? "misconfigured" : status.email}</Badge></p>
            <p className="mt-0.5 text-xs text-zinc-500">{status.email === "configured" ? "E-mails are queued and sent by the messaging worker." : status.email === "invalid" ? "The mail server settings on the server are incomplete or wrong, so the messaging worker does not start. Ask whoever runs the server to correct them." : "No mail server is set on the server, so no e-mail is queued."}</p>
          </div>
          <div>
            <p className="flex items-center gap-2 font-medium text-zinc-800">SMS <Badge tone={status.sms === "invalid" ? "red" : "amber"}>{status.sms === "invalid" ? "misconfigured" : "log-only"}</Badge></p>
            <p className="mt-0.5 text-xs text-zinc-500">{status.sms === "invalid" ? "The SMS setting on the server is not allowed, so the messaging worker does not start." : "No SMS provider is approved: SMS are recorded in the delivery log and never sent."}</p>
          </div>
        </CardBody>
      </Card>
      <SettingsForm defs={defs} values={values} canEdit={can(auth, "settings", "EDIT")} canApprove={can(auth, "settings", "APPROVE")} />
    </>
  );
}
