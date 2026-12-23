import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { APPROVAL_LABELS, SR_APPROVAL_ENTITIES, approvalLink, canDecide, commissionPaymentReversalBlockers, listApprovals } from "@/server/modules/approvals/service";
import { prisma } from "@/server/db";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates";
import { DecisionButtons } from "../../stock/adjustments/decision";

export const metadata = { title: "SR & DSR approvals" };

const TYPES = ["COMMISSION_STATEMENT", "FIELD_COLLECTION_REVERSAL", "SR_DEPOSIT_REVERSAL", "SR_SHORTAGE_WRITE_OFF", "COMMISSION_OFFSET", "SR_WRITE_OFF_REVERSAL", "COMMISSION_OFFSET_REVERSAL", "COMMISSION_PAYMENT_REVERSAL"] as const;

/**
 * Field collection and deposit reversals above the approval limit, shortage write-offs and commission offsets (B3, C3, E1).
 * Decided by another user holding both SR and accounting approval rights; an approved request is applied at once.
 */
export default async function SrApprovalsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("approvals");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const status = params.status ?? "PENDING";
  const { rows, total } = await listApprovals({ ...q, entities: SR_APPROVAL_ENTITIES, status: status === "ALL" ? undefined : status, type: params.type });
  // OD-38: the user who recorded a commission payment never decides its reversal.
  const recorded = new Set<string>();
  for (const r of rows) {
    if (r.type === "COMMISSION_PAYMENT_REVERSAL" && r.status === "PENDING" && (await commissionPaymentReversalBlockers(prisma, auth.user.id, r)).length) recorded.add(r.id);
  }
  return (
    <>
      <PageHeader title="SR & DSR approvals" description="Monthly commission statements; large reversals of field collections, deposits, write-offs, offsets and commission payments; shortage write-offs and commission offsets. An approved request is posted at once; the requester can never approve their own request." />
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
              const decidable = r.status === "PENDING" && !own && canDecide(auth, r.type) && !recorded.has(r.id);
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
                      : r.status === "PENDING" ? <span className="text-xs text-zinc-400">{own ? "Your request: another user must decide" : recorded.has(r.id) ? "You recorded this payment: another user must decide" : "Needs SR and accounting approval rights"}</span> : null}
                  </Td>
                </tr>
              );
            })}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/sr/approvals" />
      </Card>
    </>
  );
}
