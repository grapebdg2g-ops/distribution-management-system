import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { backupNotices, listBackups } from "@/server/modules/settings/backup";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { BackupManager } from "./backup-manager";

export const metadata = { title: "Database backup" };

export default async function BackupPage() {
  const { auth, allowed } = await pageAccess("settings");
  if (!allowed) return <AccessDenied />;
  if (!can(auth, "settings", "APPROVE")) {
    return (
      <>
        <PageHeader title="Database backup" />
        <Alert tone="info">Database backups contain all business data and are restricted to Admin users.</Alert>
      </>
    );
  }
  const [backups, notices] = await Promise.all([listBackups(), backupNotices()]);
  return (
    <>
      <PageHeader title="Database backup" description="Each backup holds the database and the uploaded files (attachments, logo) in one archive. Keep copies off this computer." />
      {notices.length > 0 && <div className="mb-4 space-y-2">{notices.map((n) => <Alert key={n.text} tone={n.tone}>{n.text}</Alert>)}</div>}
      <BackupManager initial={backups} />
      <Card className="mt-4">
        <CardHeader title="Backup & restore procedure" />
        <CardBody className="space-y-2 text-sm text-zinc-700">
          <p><strong>Automatic nightly backups:</strong> the service <code className="rounded bg-zinc-100 px-1">dms-backup.timer</code> runs <code className="rounded bg-zinc-100 px-1">scripts/backup.sh</code> every night. It keeps 14 daily backups on this server by default.</p>
          <p><strong>Older backups</strong> ending in <code className="rounded bg-zinc-100 px-1">.dump</code> hold the database only and can still be restored.</p>
          <p><strong>Off-site copy:</strong> the nightly run also sends the encrypted backup to the place set in <code className="rounded bg-zinc-100 px-1">BACKUP_COPY_TO</code> and keeps it there for 12 months.</p>
          <p><strong>Restore:</strong> restoring replaces all current data, so it is deliberately not available from the browser. Stop the app, then run <code className="rounded bg-zinc-100 px-1">scripts/restore.sh</code> on the server (docs/DEPLOYMENT.md §8). An encrypted backup (<code className="rounded bg-zinc-100 px-1">.age</code>) needs its secret key, which is not on this server.</p>
          <p><strong>Rehearse a restore every three months</strong> (docs/DEPLOYMENT.md §9), so that you know the backups and the key work.</p>
        </CardBody>
      </Card>
    </>
  );
}
