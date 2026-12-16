import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { ACCOUNTING_APPROVAL_ENTITIES, APPROVAL_LABELS, approvalLink, canDecide, isSystemAdmin, listApprovals } from "@/server/modules/approvals/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates";
import { DecisionButtons } from "../../stock/adjustments/decision";

export const metadata = { title: "Accounting approvals" };

const TYPES = ["JOURNAL_VOUCHER", "REVERSAL", "PERIOD_UNLOCK", "YEAR_END_CLOSE"] as const;

/**
 * Journal vouchers, reversals, unlocks and year-end closes waiting for a second person (D1, D7, D13).
 * The approver is never the requester; unlock and close need a system Admin or Super Admin.
 */
export default async function AccountingApprovalsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("approvals");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const status = params.status ?? "PENDING";
  const { rows, total } = await listApprovals({ ...q, entities: ACCOUNTING_APPROVAL_ENTITIES, status: status === "ALL" ? undefined : status, type: params.type });
  return (
    <>
      <PageHeader title="Accounting approvals" description="Journal vouchers above the approval limit or on Opening Balance Equity, large reversals, period unlocks and year-end closes. A journal voucher or reversal posts as soon as it is approved." />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <FilterSelect name="status" label="Status" options={[{ value: "PENDING", label: "Pending (default)" }, { value: "APPROVED", label: "Approved" }, { value: "REJECTED", label: "Rejected" }, { value: "ALL", label: "Everything" }]} />
          <FilterSelect name="type" label="Type" options={TYPES.map((t) => ({ value: t, label: APPROVAL_LABELS[t] }))} />
        </div>
        <Table>
          <THead><tr><Th>Requested</Th><Th>Type</Th><Th>Details</Th><Th>Status</Th><Th align="right">Decision</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={5}>{status === "PENDING" ? "Nothing waiting for approval." : "No requests match these filters."}</EmptyRow>}
            {rows.map((r) => {
              const own = r.requestedById === auth.user.id;
              const decidable = r.status === "PENDING" && !own && canDecide(auth, r.type);
              const adminOnly = r.type === "PERIOD_UNLOCK" || r.type === "YEAR_END_CLOSE";
              return (
                <tr key={r.id}>
                  <Td className="text-xs">{r.requestedBy.fullName}<br />{formatDateTime(r.createdAt)}</Td>
                  <Td className="text-xs font-medium">{APPROVAL_LABELS[r.type]}</Td>
                  <Td className="max-w-lg text-sm">
                    <Link href={approvalLink(r.entity, r.entityId)} className="text-brand-700 hover:underline">{r.reason}</Link>
                    {r.decisionNote && <div className="text-xs text-zinc-500">Note: {r.decisionNote}</div>}
                  </Td>
                  <Td><Badge tone={r.status === "APPROVED" ? "green" : r.status === "PENDING" ? "amber" : r.status === "REJECTED" ? "red" : "gray"}>{r.status.toLowerCase()}</Badge>{r.decidedBy && <div className="text-xs text-zinc-500">{r.decidedBy.fullName}</div>}</Td>
                  <Td align="right">
                    {decidable ? <DecisionButtons path={`/api/v1/approvals/${r.id}/decision`} label="this request" />
                      : r.status === "PENDING" ? <span className="text-xs text-zinc-400">{own ? "Your request: another user must decide" : adminOnly && !isSystemAdmin(auth) ? "Needs another Admin / Super Admin" : "Needs accounting approval rights"}</span> : null}
                  </Td>
                </tr>
              );
            })}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/accounting/approvals" />
      </Card>
    </>
  );
}
