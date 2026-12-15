import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { settingsView } from "@/server/modules/settings/view";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { SettingsForm } from "@/components/forms/settings-form";

export const metadata = { title: "Notification settings" };

export default async function Page() {
  const { auth, allowed } = await pageAccess("settings");
  if (!allowed) return <AccessDenied />;
  const { defs, values } = await settingsView(["NOTIFICATION"]);
  return (
    <>
      <PageHeader title="Notification settings" description="In-app notifications now; SMS and email gateways are configured in Phase 5." />
      <SettingsForm defs={defs} values={values} canEdit={can(auth, "settings", "EDIT")} canApprove={can(auth, "settings", "APPROVE")} />
    </>
  );
}
