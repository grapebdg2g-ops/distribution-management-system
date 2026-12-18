import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getFieldCollection } from "@/server/modules/sr/field-collections";
import { scopeOf } from "@/server/modules/sr/scope";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { formatBDT } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { SrStatusBadge } from "../status-badge";
import { CancelFieldCollectionDialog, PostFieldCollectionButton, SrReverseDialog } from "../../sr-actions";

export const metadata = { title: "Field collection" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="text-xs uppercase text-zinc-500">{label}</dt><dd className="mt-0.5 text-sm text-zinc-900">{children}</dd></div>;
}

export default async function FieldCollectionPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("sr", "VIEW", { selfService: true });
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const fc = await getFieldCollection(id, auth).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const scope = scopeOf(auth);
  const me = auth.user.id;
  const pending = fc.status === "PENDING";
  const canPost = pending && !scope && can(auth, "sr", "POST") && fc.createdById !== me;
  const canCancel = pending && (fc.createdById === me || (!scope && can(auth, "sr", "POST")));
  const approver = !scope && can(auth, "sr", "APPROVE") && can(auth, "accounting", "APPROVE");
  const canReverse = fc.status === "POSTED" && approver && !fc.reversal.pendingApprovalId && (fc.reversal.needsApproval || fc.postedById !== me);
  return (
    <>
      <PageHeader title={`Field collection ${fc.entryNo}`} description={<SrStatusBadge status={fc.status} />}
        actions={<div className="flex flex-wrap items-start gap-2">
          <Link href="/sr/field-collections" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">All field collections</Link>
          {canCancel && <CancelFieldCollectionDialog id={fc.id} />}
          {canReverse && <SrReverseDialog path={`/api/v1/field-collections/${fc.id}/reverse`} title="Reverse field collection" needsApproval={fc.reversal.needsApproval} threshold={fc.reversal.threshold}
            explain="The receipt is reversed: the customer owes the invoices it paid again, and the rep no longer holds this cash. The rep must still hold at least this amount (not yet deposited)." />}
          {canPost && <PostFieldCollectionButton id={fc.id} />}
        </div>} />
      {fc.repChanged && <Alert tone="warning" className="mb-4">The customer&apos;s assigned SR / DSR has changed since this entry was made, so it cannot be posted. Cancel it and enter it again for the right rep.</Alert>}
      {pending && fc.createdById === me && !fc.repChanged && <Alert tone="info" className="mb-4">You entered this collection, so another user with SR posting rights must post it.</Alert>}
      {fc.reversal.pendingApprovalId && <Alert tone="info" className="mb-4">A reversal of this collection is waiting for approval (SR &amp; DSR → Approvals).</Alert>}
      <Card className="mb-4">
        <CardBody>
          <dl className="grid gap-4 sm:grid-cols-4">
            <Row label="Customer"><Link href={`/customers/${fc.customer.id}`} className="text-brand-700 hover:underline">{fc.customer.name}</Link> <span className="font-mono text-xs text-zinc-500">{fc.customer.code}</span></Row>
            <Row label="SR / DSR">{fc.entryRep.employee.name} ({fc.entryRep.code}, {fc.entryRep.type})</Row>
            <Row label="Date collected">{formatDate(fc.date)}</Row>
            <Row label="Amount"><span className="text-lg font-semibold">{formatBDT(fc.amount.toString())}</span></Row>
            <Row label="Reference">{fc.reference || "—"}</Row>
            <Row label="Note">{fc.note || "—"}</Row>
            <Row label="Pay first">{fc.preferredInvoices.length ? fc.preferredInvoices.map((s) => s.invoiceNo).join(", ") : "Oldest invoices first"}</Row>
            <Row label="Entered by">{fc.createdByName}<br /><span className="text-xs text-zinc-500">{formatDateTime(fc.createdAt)}</span></Row>
          </dl>
        </CardBody>
      </Card>
      {fc.status !== "PENDING" && (
        <Card>
          <CardHeader title="History" />
          <CardBody>
            <dl className="grid gap-4 sm:grid-cols-3">
              {fc.postedById && <Row label="Posted">{fc.postedByName}{fc.postedAt && <><br /><span className="text-xs text-zinc-500">{formatDateTime(fc.postedAt)}</span></>}</Row>}
              {fc.payment && <Row label="Receipt"><Link href={`/sales/collections/${fc.payment.id}`} className="font-mono text-brand-700 hover:underline">{fc.payment.receiptNo}</Link>{fc.payment.journalEntry && <span className="text-xs text-zinc-500"> · journal {fc.payment.journalEntry.entryNo}</span>}</Row>}
              {fc.payment && fc.payment.allocations.length > 0 && <Row label="Paid invoices">{fc.payment.allocations.map((a) => `${a.sale.invoiceNo} (${formatBDT(a.amount.toString())})`).join(", ")}</Row>}
              {fc.cancelledById && <Row label="Cancelled">{fc.cancelledByName}: {fc.cancelReason}</Row>}
              {fc.reversedById && <Row label="Reversed">{fc.reversedByName}: {fc.reversalReason}{fc.reversalEntry && <span className="text-xs text-zinc-500"> · journal {fc.reversalEntry.entryNo}</span>}</Row>}
            </dl>
          </CardBody>
        </Card>
      )}
    </>
  );
}
