import { requireAuth, clientPermissions } from "@/server/auth/current";
import { getCompany, currentFinancialYear } from "@/server/modules/settings/service";
import { prisma } from "@/server/db";
import { AppShell } from "@/components/layout/app-shell";
import pkg from "../../../package.json";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const auth = await requireAuth();
  const [company, fy, unread] = await Promise.all([
    getCompany(),
    currentFinancialYear(),
    prisma.notification.count({ where: { userId: auth.user.id, readAt: null } }),
  ]);
  return (
    <AppShell
      info={{
        companyName: company.name,
        hasLogo: !!company.logoPath,
        financialYear: fy?.name ?? null,
        user: { fullName: auth.user.fullName, username: auth.user.username, roleName: auth.user.roleName },
        permissions: clientPermissions(auth),
        selfService: !!auth.selfServiceRepId,
        unread,
        version: pkg.version,
      }}
    >
      {children}
    </AppShell>
  );
}
