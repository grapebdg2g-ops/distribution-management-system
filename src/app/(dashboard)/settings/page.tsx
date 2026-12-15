import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getCompany } from "@/server/modules/settings/service";
import { settingsView } from "@/server/modules/settings/view";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { SettingsForm } from "@/components/forms/settings-form";
import { CompanyForm } from "./company-form";

export const metadata = { title: "Company settings" };

export default async function CompanySettingsPage() {
  const { auth, allowed } = await pageAccess("settings");
  if (!allowed) return <AccessDenied />;
  const [company, general] = await Promise.all([getCompany(), settingsView(["GENERAL"])]);
  const canEdit = can(auth, "settings", "EDIT");
  return (
    <>
      <PageHeader title="Company" description="Company profile used on invoices, reports and the top bar." />
      <CompanyForm
        company={{ name: company.name, address: company.address ?? "", mobile: company.mobile ?? "", email: company.email ?? "", tinNo: company.tinNo ?? "", hasLogo: !!company.logoPath }}
        canEdit={canEdit}
      />
      <h2 className="mb-3 mt-8 text-base font-semibold text-zinc-900">General</h2>
      <SettingsForm defs={general.defs} values={general.values} canEdit={canEdit} canApprove={can(auth, "settings", "APPROVE")} />
    </>
  );
}
