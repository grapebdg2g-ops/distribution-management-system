import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { settingsView } from "@/server/modules/settings/view";
import { isAdminRole } from "@/server/modules/settings/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { SettingsForm } from "@/components/forms/settings-form";

export const metadata = { title: "Business settings" };

export default async function Page() {
  const { auth, allowed } = await pageAccess("settings");
  if (!allowed) return <AccessDenied />;
  const { defs, values } = await settingsView(["BUSINESS"]);
  return (
    <>
      <PageHeader title="Business settings" description="Pricing, credit limits, VAT, discounts, stock policy and approvals." />
      <SettingsForm defs={defs} values={values} canEdit={can(auth, "settings", "EDIT")} canApprove={can(auth, "settings", "APPROVE")} isAdmin={isAdminRole(auth)} />
    </>
  );
}
