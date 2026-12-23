import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listBackups } from "@/server/modules/settings/backup";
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
  const backups = await listBackups();
  return (
    <>
      <PageHeader title="Database backup" description="Each backup holds the database and the uploaded files (attachments, logo) in one archive. Keep copies off this computer." />
      <BackupManager initial={backups} />
      <Card className="mt-4">
        <CardHeader title="Backup & restore procedure" />
        <CardBody className="space-y-2 text-sm text-zinc-700">
          <p><strong>Automatic nightly backups:</strong> schedule <code className="rounded bg-zinc-100 px-1">scripts/backup.sh</code> (cron / Windows Task Scheduler). It keeps 14 daily backups by default.</p>
          <p><strong>Older backups</strong> ending in <code className="rounded bg-zinc-100 px-1">.dump</code> hold the database only and can still be restored.</p>
          <p><strong>Off-site copy:</strong> copy the <code className="rounded bg-zinc-100 px-1">backups/</code> folder to an external drive or cloud storage daily.</p>
          <p><strong>Restore:</strong> restoring replaces all current data, so it is deliberately not available from the browser. Stop the app, then run <code className="rounded bg-zinc-100 px-1">scripts/restore.sh backups/&lt;file&gt;.tar</code> (see README → Backup &amp; Restore).</p>
          <p><strong>Test restores monthly</strong> into a separate database to make sure backups are usable.</p>
        </CardBody>
      </Card>
    </>
  );
}
