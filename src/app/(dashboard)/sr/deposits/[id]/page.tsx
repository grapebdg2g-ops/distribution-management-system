import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getDeposit } from "@/server/modules/sr/deposits";
import { scopeOf } from "@/server/modules/sr/scope";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { formatBDT } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { SrStatusBadge } from "../../field-collections/status-badge";
import { SrReverseDialog } from "../../sr-actions";

export const metadata = { title: "SR / DSR deposit" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="text-xs uppercase text-zinc-500">{label}</dt><dd className="mt-0.5 text-sm text-zinc-900">{children}</dd></div>;
}

export default async function DepositPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const scope = scopeOf(auth);
  const d = await getDeposit(id, scope).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const approver = !scope && can(auth, "sr", "APPROVE") && can(auth, "accounting", "APPROVE");
  const canReverse = d.status === "POSTED" && approver && !d.reversal.pendingApprovalId && (d.reversal.needsApproval || d.createdById !== auth.user.id);
  return (
    <>
      <PageHeader title={`Deposit ${d.depositNo}`} description={<SrStatusBadge status={d.status} />}
        actions={<div className="flex gap-2">
          <Link href="/sr/deposits" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">All deposits</Link>
          {canReverse && <SrReverseDialog path={`/api/v1/sr-deposits/${d.id}/reverse`} title="Reverse deposit" needsApproval={d.reversal.needsApproval} threshold={d.reversal.threshold} overdraw
            explain="The money goes back out of the account it was deposited into, and the rep holds this cash again." />}
        </div>} />
      {d.reversal.pendingApprovalId && <Alert tone="info" className="mb-4">A reversal of this deposit is waiting for approval (SR &amp; DSR → Approvals).</Alert>}
      <Card>
        <CardBody>
          <dl className="grid gap-4 sm:grid-cols-4">
            <Row label="SR / DSR"><Link href={`/sr/${d.rep.id}`} className="text-brand-700 hover:underline">{d.rep.employee.name}</Link> ({d.rep.code})</Row>
            <Row label="Date">{formatDate(d.date)}</Row>
            <Row label="Deposited into">{d.moneyAccount.name}</Row>
            <Row label="Amount"><span className="text-lg font-semibold">{formatBDT(d.amount.toString())}</span></Row>
            <Row label="Reference">{d.reference || "—"}</Row>
            <Row label="Note">{d.note || "—"}</Row>
            <Row label="Posted by">{d.createdByName}<br /><span className="text-xs text-zinc-500">{formatDateTime(d.createdAt)}{d.journalEntry && ` · journal ${d.journalEntry.entryNo}`}</span></Row>
            {d.reversedById && <Row label="Reversed">{d.reversedByName}: {d.reversalReason}{d.reversalEntry && <span className="text-xs text-zinc-500"> · journal {d.reversalEntry.entryNo}</span>}</Row>}
          </dl>
        </CardBody>
      </Card>
    </>
  );
}
