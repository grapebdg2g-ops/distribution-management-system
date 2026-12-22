import Link from "next/link";
import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { mayDecideSalaryPaymentReversal } from "@/server/modules/approvals/service";
import { getPayment } from "@/server/modules/salary/payments";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { formatBDT } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { PaymentReversalDecision, ReversePaymentDialog } from "../../payment-actions";
import { PaymentStatusBadge, SalaryTabs } from "../../tabs";

export const metadata = { title: "Salary payment" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="text-xs uppercase text-zinc-500">{label}</dt><dd className="mt-0.5 text-sm text-zinc-900">{children}</dd></div>;
}

/**
 * A salary payment (salary:VIEW) and its reversal. Reverse needs salary:APPROVE: at or below the threshold directly,
 * never by the recorder (P5) or the paid employee's login (Q3); above it a request, which the recorder (Q1) and the
 * payee's login (OD-7) may also make, decided by an independent approver.
 */
export default async function SalaryPaymentPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("salary");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const p = await getPayment(id, auth).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const approve = can(auth, "salary", "APPROVE");
  const open = p.status === "PAID";
  // Direct reversal: never the recorder or the payee; a request (above the threshold): anyone with salary:APPROVE.
  const mayReverse = open && approve && (p.reversalNeedsApproval || (!p.viewer.isRecorder && !p.viewer.isPayee));
  const pending = p.requests.find((r) => r.status === "PENDING") ?? null;
  const mayDecide = !!pending && pending.requestedById !== auth.user.id
    && (await mayDecideSalaryPaymentReversal(prisma, auth, { type: "SALARY_PAYMENT_REVERSAL", entity: "SalaryPayment", entityId: p.id }));
  return (
    <>
      <PageHeader title={`Salary payment ${p.paymentNo}`} description={<>{p.employee.name} ({p.employee.code}) · {p.sheet.monthLabel} · <PaymentStatusBadge status={p.status} /></>}
        actions={<div className="flex flex-wrap gap-2 print:hidden">
          <Link href="/salary/payments" className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">All payments</Link>
          {p.hasPayslip && <Link href={`/salary/payslips/${p.sheetLineId}`} className="inline-flex h-10 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50">Payslip</Link>}
          {mayReverse && <ReversePaymentDialog paymentId={p.id} paymentNo={p.paymentNo} amount={p.amount} threshold={p.threshold} needsApproval={p.reversalNeedsApproval} />}
        </div>} />
      <SalaryTabs active="payments" />

      {open && approve && !p.reversalNeedsApproval && p.viewer.isRecorder && <Alert tone="info" className="mb-4">You recorded this payment, so another user must reverse it.</Alert>}
      {open && approve && !p.reversalNeedsApproval && p.viewer.isPayee && <Alert tone="info" className="mb-4">This payment is your own salary, so another user must reverse it.</Alert>}
      {pending && (
        <Card className="mb-4">
          <CardBody className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm text-zinc-700">
              <p className="font-medium text-zinc-900">A reversal is waiting for approval</p>
              <p>Requested by {pending.requestedBy} on {formatDateTime(pending.createdAt)}.</p>
              {!mayDecide && <p className="text-xs text-zinc-500">{pending.requestedById === auth.user.id ? "Your request: another user must decide it."
                : p.viewer.isRecorder ? "You recorded this payment, so another user must decide its reversal."
                : p.viewer.isPayee ? "This payment is your own salary, so another user must decide its reversal."
                : "Needs salary and approval rights."}</p>}
            </div>
            {mayDecide && <PaymentReversalDecision approvalId={pending.id} />}
          </CardBody>
        </Card>
      )}
      {p.reversal && <Alert tone="info" className="mb-4">Reversed by {p.reversal.reversalNo} on {formatDate(p.reversal.date)} ({p.reversal.by}): {p.reversal.reason}. The amount is unpaid again.</Alert>}

      <Card className="mb-4">
        <CardBody>
          <dl className="grid gap-4 sm:grid-cols-4">
            <Row label="Amount"><span className="text-lg font-semibold">{formatBDT(p.amount)}</span></Row>
            <Row label="Date">{formatDate(p.date)}</Row>
            <Row label="Paid from">{p.moneyAccount.name}</Row>
            <Row label="Reference">{p.reference ?? "—"}</Row>
            <Row label="Salary sheet"><Link href={`/salary/${p.sheet.id}`} className="font-mono text-xs text-brand-700 hover:underline">{p.sheet.sheetNo}</Link> · {p.sheet.monthLabel}</Row>
            <Row label="Line net / unpaid now">{formatBDT(p.line.net)} / {formatBDT(p.line.unpaid)}</Row>
            <Row label="Recorded by">{p.createdBy}</Row>
            <Row label="Journal"><span className="font-mono text-xs">{p.journalEntry.entryNo}</span>{p.reversal && <> · reversal <span className="font-mono text-xs">{p.reversal.journalEntry.entryNo}</span></>}</Row>
            <Row label="Reversal threshold">{formatBDT(p.threshold)}</Row>
            {p.note && <Row label="Note">{p.note}</Row>}
          </dl>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Reversal requests" />
        <Table>
          <THead><tr><Th>Requested</Th><Th>Status</Th><Th>Decision</Th></tr></THead>
          <TBody>
            {p.requests.length === 0 && <EmptyRow colSpan={3}>No reversal requests.</EmptyRow>}
            {p.requests.map((r) => (
              <tr key={r.id}>
                <Td className="text-xs">{r.requestedBy}<br />{formatDateTime(r.createdAt)}</Td>
                <Td><Badge tone={r.status === "APPROVED" ? "green" : r.status === "PENDING" ? "amber" : r.status === "REJECTED" ? "red" : "gray"}>{r.status.toLowerCase()}</Badge></Td>
                <Td className="text-xs">{r.decidedBy ? <>{r.decidedBy} · {formatDateTime(r.decidedAt)}</> : "—"}{r.decisionNote && <div className="text-zinc-500">{r.decisionNote}</div>}</Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
