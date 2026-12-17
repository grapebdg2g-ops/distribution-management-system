import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listFinancialYears } from "@/server/modules/settings/service";
import { periodOverview } from "@/server/modules/accounting/period";
import { isSystemAdmin } from "@/server/modules/approvals/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatDateTime, todayISO } from "@/lib/dates";
import { CreateFinancialYear, SetCurrentButton } from "./fy-actions";
import { LockDialog, UnlockRequestDialog } from "./period-actions";

export const metadata = { title: "Financial years" };

export default async function FinancialYearsPage() {
  const { auth, allowed } = await pageAccess("settings");
  if (!allowed) return <AccessDenied />;
  const [fys, periods] = await Promise.all([listFinancialYears(), periodOverview()]);
  const entries = new Map(fys.map((f) => [f.id, f.entries]));
  const canEdit = can(auth, "settings", "EDIT");
  const canLock = can(auth, "accounting", "APPROVE");
  const admin = isSystemAdmin(auth);
  const today = todayISO();
  return (
    <>
      <PageHeader
        title="Financial years"
        description="Every posting must fall inside an open financial year, after its lock date. The lock moves forward only; moving it back or closing a year needs two different Admins. A closed year never reopens."
        actions={canEdit && <CreateFinancialYear />}
      />
      <Card>
        <Table>
          <THead><tr><Th>Name</Th><Th>Start</Th><Th>End</Th><Th>Status</Th><Th>Locked through</Th><Th align="right">Journal entries</Th><Th align="right"> </Th></tr></THead>
          <TBody>
            {periods.length === 0 && <EmptyRow colSpan={7}>No financial years. Create one to start posting.</EmptyRow>}
            {periods.map((f) => {
              const maxLock = [f.endDate, today].sort()[0];
              return (
                <tr key={f.id}>
                  <Td className="font-medium text-zinc-900">{f.name}</Td>
                  <Td>{formatDate(f.startDate)}</Td>
                  <Td>{formatDate(f.endDate)}</Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      {f.isCurrent && <Badge tone="brand">current</Badge>}
                      <Badge tone={f.isClosed ? "gray" : f.lockedThrough ? "amber" : "green"}>{f.isClosed ? "closed" : f.lockedThrough ? "locked" : "open"}</Badge>
                    </div>
                    {f.pending && <p className="mt-1 text-xs text-amber-700">{f.pending.type === "PERIOD_UNLOCK" ? "Unlock" : "Close"} request by {f.pending.by} waiting for approval</p>}
                  </Td>
                  <Td>
                    {f.lockedThrough ? formatDate(f.lockedThrough) : "—"}
                    {f.lockedBy && <p className="text-xs text-zinc-500">by {f.lockedBy}{f.lockedAt ? `, ${formatDateTime(f.lockedAt)}` : ""}</p>}
                    {f.isClosed && f.closedBy && <p className="text-xs text-zinc-500">closed by {f.closedBy}{f.closedAt ? `, ${formatDateTime(f.closedAt)}` : ""}</p>}
                  </Td>
                  <Td align="right">{entries.get(f.id) ?? 0}</Td>
                  <Td align="right">
                    <div className="flex flex-wrap justify-end gap-2">
                      {canEdit && !f.isCurrent && !f.isClosed && <SetCurrentButton id={f.id} name={f.name} />}
                      {canLock && !f.isClosed && f.startDate <= today && f.lockedThrough !== f.endDate && <LockDialog id={f.id} name={f.name} current={f.lockedThrough} min={f.startDate} max={maxLock} />}
                      {admin && !f.isClosed && f.lockedThrough && !f.pending && <UnlockRequestDialog id={f.id} name={f.name} current={f.lockedThrough} min={f.startDate} />}
                      {!f.isClosed && f.endDate < today && can(auth, "accounting", "VIEW") && (
                        <Link href={`/settings/financial-years/${f.id}/close`} className="inline-flex h-8 items-center rounded-lg px-3 text-sm font-medium text-brand-700 ring-1 ring-brand-200 hover:bg-brand-50">Year-end close</Link>
                      )}
                    </div>
                  </Td>
                </tr>
              );
            })}
          </TBody>
        </Table>
      </Card>
      <p className="mt-3 text-xs text-zinc-500">Unlock and close requests are decided in Accounting → Approvals by a second Admin or Super Admin.</p>
    </>
  );
}
