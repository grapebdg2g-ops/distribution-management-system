import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listQuery } from "@/server/http/handler";
import { listBatches } from "@/server/modules/messaging/reminders";
import { messagingStatus } from "@/server/modules/messaging/config";
import { getSettings } from "@/server/modules/settings/service";
import { areaChoices } from "@/server/modules/sr/areas";
import { repOptions } from "@/server/modules/sr/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { formatDateTime } from "@/lib/dates";
import { MessagingTabs } from "../tabs";
import { ReminderForm } from "./reminder-form";

export const metadata = { title: "Due reminders" };

/** Bulk due reminders (docs/PHASE5_STEP7_PLAN.md §6): messaging:CREATE and customers:VIEW. */
export default async function RemindersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("messaging", "CREATE");
  if (!allowed || !can(auth, "customers", "VIEW")) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const [{ rows, total }, areas, reps, settings] = await Promise.all([listBatches(auth, q), areaChoices(), repOptions(), getSettings()]);
  return (
    <>
      <PageHeader title="Due reminders" description="Remind customers of their balance due by SMS or e-mail. Preview first; nothing is queued until you confirm." />
      <MessagingTabs active="reminders" canRemind />
      <ReminderForm
        areas={areas.map((a) => ({ value: a.id, label: a.name }))} reps={reps.map((r) => ({ value: r.id, label: `${r.name} (${r.code})` }))}
        defaultDays={settings["notify.dueReminderDays"]} emailReady={messagingStatus().email === "configured"} />
      <Card className="mt-4">
        <CardHeader title="Earlier batches" />
        <Table>
          <THead><tr><Th>Batch</Th><Th>Queued</Th><Th>By</Th><Th>Channels</Th><Th align="right">Messages</Th><Th align="right">Skipped</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={6}>No reminders queued yet.</EmptyRow>}
            {rows.map((b) => (
              <tr key={b.id}>
                <Td><Link href={`/messaging/reminders/${b.id}`} className="font-mono text-sm font-medium text-brand-700 hover:underline">{b.batchNo}</Link></Td>
                <Td className="whitespace-nowrap text-xs">{formatDateTime(b.createdAt)}</Td>
                <Td>{b.createdBy.fullName}</Td>
                <Td>{b.channels.map((c) => (c === "SMS" ? "SMS" : "E-mail")).join(", ")}</Td>
                <Td align="right">{b.queuedCount}</Td><Td align="right">{b.skippedCount}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/messaging/reminders" />
      </Card>
    </>
  );
}
