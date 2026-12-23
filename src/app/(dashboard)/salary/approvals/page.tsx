import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { APPROVAL_LABELS, canDecide } from "@/server/modules/approvals/service";
import { salaryApprovals } from "@/server/modules/salary/sheets";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates";
import { SheetDecision } from "../salary-actions";
import { PaymentReversalDecision } from "../payment-actions";
import { SalaryTabs } from "../tabs";

export const metadata = { title: "Salary approvals" };

/**
 * Salary sheet, sheet reversal and (Step 6d) payment reversal requests (salary:VIEW). They appear only here, never in the general approvals lists.
 * Decided by another user holding salary and approval rights who is not a maker and whose own salary is not on the sheet.
 */
export default async function SalaryApprovalsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("salary");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const status = params.status ?? "PENDING";
  const { rows, total } = await salaryApprovals({ ...q, status: status === "ALL" ? undefined : status }, auth);
  return (
    <>
      <PageHeader title="Salary approvals" description="Approving a salary sheet posts it at once; approving a reversal request reverses the sheet or payment at once. The requester can never decide their own request." />
      <SalaryTabs active="approvals" />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <FilterSelect name="status" label="Status" options={[{ value: "PENDING", label: "Pending (default)" }, { value: "APPROVED", label: "Approved" }, { value: "REJECTED", label: "Rejected" }, { value: "ALL", label: "Everything" }]} />
        </div>
        <Table>
          <THead><tr><Th>Requested</Th><Th>Type</Th><Th>Details</Th><Th>Status</Th><Th align="right">Decision</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={5}>{status === "PENDING" ? "Nothing waiting for approval." : "No requests match."}</EmptyRow>}
            {rows.map((r) => {
              const own = r.requestedById === auth.user.id;
              const payment = r.type === "SALARY_PAYMENT_REVERSAL";
              // A payment reversal's recorder and payee may not decide it (P5, Q3): no Approve or Reject for them.
              const hard = payment ? r.blockers[0] : r.blockers.find((b) => b.code === "MAKER" || b.code === "OWN_LINE");
              const monthOpen = payment ? undefined : r.blockers.find((b) => b.code !== "MAKER" && b.code !== "OWN_LINE"); // month open, or stale / incomplete (OD-3)
              const decidable = r.status === "PENDING" && !own && canDecide(auth, r.type);
              return (
                <tr key={r.id}>
                  <Td className="text-xs">{r.requestedBy}<br />{formatDateTime(r.createdAt)}</Td>
                  <Td className="text-xs font-medium">{APPROVAL_LABELS[r.type]}</Td>
                  <Td className="max-w-lg text-sm">
                    <Link href={payment ? `/salary/payments/${r.entityId}` : `/salary/${r.entityId}`} className="text-brand-700 hover:underline">{r.reason}</Link>
                    {r.decisionNote && <div className="text-xs text-zinc-500">Note: {r.decisionNote}</div>}
                    {r.status === "PENDING" && (hard || monthOpen) && <div className="text-xs text-zinc-500">{(hard ?? monthOpen)?.message}</div>}
                  </Td>
                  <Td><Badge tone={r.status === "APPROVED" ? "green" : r.status === "PENDING" ? "amber" : r.status === "REJECTED" ? "red" : "gray"}>{r.status.toLowerCase()}</Badge>{r.decidedBy && <div className="text-xs text-zinc-500">{r.decidedBy}</div>}</Td>
                  <Td align="right">
                    {decidable && payment ? (hard ? <span className="text-xs text-zinc-400">Another user must decide</span> : <PaymentReversalDecision approvalId={r.id} />)
                      : decidable ? <SheetDecision approvalId={r.id} approveHidden={!!hard} approveDisabledReason={monthOpen?.message ?? null} reversal={r.type === "SALARY_SHEET_REVERSAL"} />
                      : r.status === "PENDING" ? <span className="text-xs text-zinc-400">{own ? "Your request: another user must decide" : "Needs salary and approval rights"}</span> : null}
                  </Td>
                </tr>
              );
            })}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/salary/approvals" />
      </Card>
    </>
  );
}
