import Link from "next/link";
import { notFound } from "next/navigation";
import { Pencil } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { getVoucher, VOUCHER_LABEL } from "@/server/modules/accounting/vouchers";
import { approvalThreshold } from "@/server/modules/accounting/reversals";
import { prisma } from "@/server/db";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { AttachmentsCard } from "@/app/(dashboard)/attachments-card";
import { Alert } from "@/components/ui/alert";
import { dec, formatBDT, moneyStr } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { DeleteDraftButton, PrintButton } from "../../../purchases/purchase-actions";
import { AccountingReverseDialog } from "../../doc-actions";
import { PostVoucherButton } from "../voucher-actions";
import { VoucherStatusBadge } from "../status-badge";

export const metadata = { title: "Voucher" };

export default async function VoucherPage({ params }: { params: Promise<{ id: string }> }) {
  const { auth, allowed } = await pageAccess("accounting");
  if (!allowed) return <AccessDenied />;
  const { id } = await params;
  const v = await getVoucher(id).catch((e) => { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; });
  const isDraft = v.status === "DRAFT";
  let needsApproval: string | null = null;
  if (isDraft && v.type === "JOURNAL") {
    const obe = await prisma.chartOfAccount.findUnique({ where: { systemKey: "OPENING_EQUITY" }, select: { id: true } });
    const threshold = await approvalThreshold(prisma);
    if (v.lines.some((l) => l.accountId === obe?.id)) needsApproval = "it uses Opening Balance Equity (3900)";
    else if (dec(v.totalDebit).gt(threshold)) needsApproval = `it is above ${formatBDT(moneyStr(threshold))}`;
  }
  const pending = v.approvals.find((a) => a.status === "PENDING");
  return (
    <>
      <PageHeader title={`${VOUCHER_LABEL[v.type]} ${v.voucherNo ?? "(draft)"}`} description={<Link href="/accounting/vouchers" className="text-brand-700 hover:underline print:hidden">← Vouchers</Link>}
        actions={<div className="flex flex-wrap gap-2 print:hidden">
          {v.status !== "DRAFT" && <PrintButton />}
          {isDraft && can(auth, "accounting", "EDIT") && <Link href={`/accounting/vouchers/${id}/edit`} className="inline-flex h-10 items-center gap-2 rounded-lg px-4 text-sm font-medium text-zinc-700 ring-1 ring-zinc-200 hover:bg-zinc-50"><Pencil className="h-4 w-4" />Edit</Link>}
          {isDraft && can(auth, "accounting", "DELETE") && <DeleteDraftButton path={`/api/v1/vouchers/${id}`} back="/accounting/vouchers" />}
          {isDraft && can(auth, "accounting", "POST") && <PostVoucherButton id={id} disabled={!v.balanced} needsApproval={needsApproval} />}
          {v.status === "POSTED" && can(auth, "accounting", "APPROVE") && v.reversalRule && !v.reversalRule.pendingApprovalId &&
            <AccountingReverseDialog path={`/api/v1/vouchers/${id}/reverse`} what={v.voucherNo ?? "voucher"} needsApproval={v.reversalRule.needsApproval} threshold={v.reversalRule.threshold} />}
        </div>} />
      {pending && <Alert tone="warning" className="mb-4 print:hidden">Waiting for approval ({pending.type === "REVERSAL" ? "reversal" : "posting"}), requested by {pending.requestedBy.fullName}. <Link href="/accounting/approvals" className="underline">Open approvals</Link></Alert>}
      {isDraft && !v.balanced && <Alert tone="warning" className="mb-4">Debits and credits are not equal yet. Edit the draft before posting.</Alert>}
      <Card className="mb-4">
        <CardHeader title={<span className="flex items-center gap-2">{v.voucherNo ?? "Draft"} <VoucherStatusBadge status={v.status} /></span>} />
        <dl className="grid gap-x-8 gap-y-3 p-4 text-sm sm:grid-cols-3">
          <Item label="Date">{formatDate(v.date)}</Item>
          <Item label="Amount"><span className="font-semibold">{formatBDT(v.totalDebit)}</span></Item>
          <Item label="Reference">{v.reference || "—"}</Item>
          <Item label="Narration" wide>{v.narration}</Item>
          <Item label="Prepared by">{v.createdBy ?? "—"} · {formatDateTime(v.createdAt)}</Item>
          {v.submittedBy && v.status !== "DRAFT" && <Item label="Submitted by">{v.submittedBy}</Item>}
          {v.postedBy && <Item label="Posted by">{v.postedBy}{v.postedAt && ` · ${formatDateTime(v.postedAt)}`}</Item>}
          {v.approvedBy && <Item label="Approved by">{v.approvedBy}</Item>}
          {v.journalEntry && <Item label="Journal entry"><span className="font-mono text-xs">{v.journalEntry.entryNo}</span></Item>}
          {v.status === "REVERSED" && <>
            <Item label="Reversed by">{v.reversedBy ?? "—"}{v.reversal && <> · entry <span className="font-mono text-xs">{v.reversal.entryNo}</span> dated {formatDate(v.reversal.date)}</>}</Item>
            <Item label="Reversal reason">{v.reversalReason}</Item>
          </>}
        </dl>
      </Card>
      <Card className="mb-4">
        <Table>
          <THead><tr><Th>Account</Th><Th>Customer / supplier</Th><Th>Memo</Th><Th align="right">Debit (৳)</Th><Th align="right">Credit (৳)</Th></tr></THead>
          <TBody>
            {v.lines.map((l) => (
              <tr key={l.id}>
                <Td><span className="font-mono text-xs">{l.account.code}</span> {l.account.name}</Td>
                <Td>{l.customer ? `${l.customer.name} (${l.customer.code})` : l.supplier ? `${l.supplier.companyName} (${l.supplier.code})` : ""}</Td>
                <Td>{l.memo}</Td>
                <Td align="right">{l.debit !== "0.00" ? formatBDT(l.debit, { symbol: false }) : ""}</Td>
                <Td align="right">{l.credit !== "0.00" ? formatBDT(l.credit, { symbol: false }) : ""}</Td>
              </tr>
            ))}
            <tr className="font-semibold"><Td colSpan={3}>Total</Td><Td align="right">{formatBDT(v.totalDebit, { symbol: false })}</Td><Td align="right">{formatBDT(v.totalCredit, { symbol: false })}</Td></tr>
          </TBody>
        </Table>
      </Card>
      {v.approvals.length > 0 && (
        <Card className="print:hidden">
          <CardHeader title="Approval trail" />
          <Table>
            <THead><tr><Th>Requested</Th><Th>For</Th><Th>By</Th><Th>Status</Th><Th>Decided by</Th><Th>Note</Th></tr></THead>
            <TBody>
              {v.approvals.map((a) => (
                <tr key={a.id}>
                  <Td>{formatDateTime(a.createdAt)}</Td>
                  <Td>{a.type === "REVERSAL" ? "Reversal" : "Posting"}</Td>
                  <Td>{a.requestedBy.fullName}</Td>
                  <Td><Badge tone={a.status === "APPROVED" ? "green" : a.status === "REJECTED" ? "red" : "amber"}>{a.status.toLowerCase()}</Badge></Td>
                  <Td>{a.decidedBy?.fullName ?? "—"}{a.decidedAt && ` · ${formatDateTime(a.decidedAt)}`}</Td>
                  <Td>{a.decisionNote}</Td>
                </tr>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
      <AttachmentsCard auth={auth} entity="VOUCHER" entityId={id} status={v.status} />
    </>
  );
}

function Item({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return <div className={wide ? "sm:col-span-3" : undefined}><dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">{label}</dt><dd className="mt-0.5 text-zinc-900">{children}</dd></div>;
}
