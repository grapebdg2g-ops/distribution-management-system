import { requireAuth } from "@/server/auth/current";
import { prisma } from "@/server/db";
import { PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ChangePasswordForm } from "@/components/forms/change-password-form";
import { formatDateTime } from "@/lib/dates";

export const metadata = { title: "My profile" };

export default async function ProfilePage() {
  const auth = await requireAuth();
  const [user, sessions, logins] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: auth.user.id } }),
    prisma.session.findMany({ where: { userId: auth.user.id, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { lastSeenAt: "desc" } }),
    prisma.loginHistory.findMany({ where: { userId: auth.user.id }, orderBy: { createdAt: "desc" }, take: 10 }),
  ]);
  return (
    <>
      <PageHeader title="My profile" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Account" />
          <CardBody>
            <dl className="grid grid-cols-[auto,1fr] gap-x-6 gap-y-2 text-sm">
              <dt className="text-zinc-500">Name</dt><dd>{user.fullName}</dd>
              <dt className="text-zinc-500">Username</dt><dd>{user.username}</dd>
              <dt className="text-zinc-500">Email</dt><dd>{user.email ?? "—"}</dd>
              <dt className="text-zinc-500">Mobile</dt><dd>{user.mobile ?? "—"}</dd>
              <dt className="text-zinc-500">Role</dt><dd>{auth.user.roleName}</dd>
              <dt className="text-zinc-500">Password changed</dt><dd>{user.passwordChangedAt ? formatDateTime(user.passwordChangedAt) : "Never"}</dd>
            </dl>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Change password" />
          <CardBody><ChangePasswordForm /></CardBody>
        </Card>
        <Card>
          <CardHeader title={`Active sessions (${sessions.length})`} />
          <CardBody className="p-0">
            <ul className="divide-y divide-zinc-100 text-sm">
              {sessions.map((s) => (
                <li key={s.id} className="px-4 py-2.5">
                  <p className="font-medium">{s.id === auth.sessionId ? "This device" : (s.userAgent ?? "Unknown device").slice(0, 70)}</p>
                  <p className="text-xs text-zinc-500">IP {s.ip ?? "—"} · signed in {formatDateTime(s.createdAt)} · last active {formatDateTime(s.lastSeenAt)}</p>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Recent sign-in activity" />
          <CardBody className="p-0">
            <ul className="divide-y divide-zinc-100 text-sm">
              {logins.map((l) => (
                <li key={l.id} className="flex justify-between px-4 py-2.5">
                  <span>{l.success ? "Signed in" : `Failed (${(l.reason ?? "").toLowerCase().replace(/_/g, " ")})`}<span className="block text-xs text-zinc-500">IP {l.ip ?? "—"}</span></span>
                  <span className="text-xs text-zinc-500">{formatDateTime(l.createdAt)}</span>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
