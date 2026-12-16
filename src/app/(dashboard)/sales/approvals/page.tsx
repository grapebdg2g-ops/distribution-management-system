import Link from "next/link";
import { pageAccess } from "@/server/auth/current";
import { APPROVAL_LABELS, canDecide, listApprovals } from "@/server/modules/approvals/service";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { FilterSelect } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatNumber } from "@/lib/money";
import { formatDateTime } from "@/lib/dates";
import { DecisionButtons } from "../../stock/adjustments/decision";

export const metadata = { title: "Sales approvals" };

type BelowCost = { customer: string; grandTotal: string; lines: { saleItemId: string; name: string; qty: string; netUnit: string; wac: string; lossPerUnit: string }[] };
type Credit = { customer: string; creditLimit: string; balance: string; grandTotal: string; paid: string; exposure: string };

/** Below-cost prices and credit-limit overrides waiting for a second person (decisions Q1, Q8). */
export default async function SalesApprovalsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("approvals");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const status = params.status ?? "PENDING";
  const { rows, total } = await listApprovals({ ...q, entity: "Sale", status: status === "ALL" ? undefined : status, type: params.type });
  return (
    <>
      <PageHeader title="Sales approvals" description="Below-cost prices and credit-limit overrides. The approver must be a different person from the requester, the invoice's creator and whoever posts it, and needs sales approval rights." />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <FilterSelect name="status" label="Status" options={[{ value: "PENDING", label: "Pending (default)" }, { value: "APPROVED", label: "Approved" }, { value: "REJECTED", label: "Rejected" }, { value: "CANCELLED", label: "Cancelled" }, { value: "ALL", label: "Everything" }]} />
          <FilterSelect name="type" label="Type" options={[{ value: "PRICE_BELOW_COST", label: APPROVAL_LABELS.PRICE_BELOW_COST }, { value: "CREDIT_LIMIT_OVERRIDE", label: APPROVAL_LABELS.CREDIT_LIMIT_OVERRIDE }]} />
        </div>
        <Table>
          <THead><tr><Th>Requested</Th><Th>Type</Th><Th>Details</Th><Th>Status</Th><Th align="right">Decision</Th></tr></THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={5}>{status === "PENDING" ? "Nothing waiting for approval." : "No requests match these filters."}</EmptyRow>}
            {rows.map((r) => {
              const decidable = r.status === "PENDING" && r.requestedById !== auth.user.id && canDecide(auth, r.type);
              const p = r.payload as unknown;
              return (
                <tr key={r.id}>
                  <Td className="text-xs">{r.requestedBy.fullName}<br />{formatDateTime(r.createdAt)}</Td>
                  <Td className="text-xs font-medium">{APPROVAL_LABELS[r.type]}</Td>
                  <Td className="max-w-lg text-sm">
                    <Link href={`/sales/${r.entityId}`} className="text-brand-700 hover:underline">{r.reason}</Link>
                    {r.type === "PRICE_BELOW_COST" && <BelowCostDetails p={p as BelowCost} />}
                    {r.type === "CREDIT_LIMIT_OVERRIDE" && <CreditDetails p={p as Credit} />}
                    {r.decisionNote && <div className="text-xs text-zinc-500">Note: {r.decisionNote}</div>}
                  </Td>
                  <Td><Badge tone={r.status === "APPROVED" ? "green" : r.status === "PENDING" ? "amber" : r.status === "REJECTED" ? "red" : "gray"}>{r.status.toLowerCase()}</Badge>{r.decidedBy && <div className="text-xs text-zinc-500">{r.decidedBy.fullName}</div>}</Td>
                  <Td align="right">
                    {decidable ? <DecisionButtons path={`/api/v1/approvals/${r.id}/decision`} label="this request" />
                      : r.status === "PENDING" ? <span className="text-xs text-zinc-400">{r.requestedById === auth.user.id ? "Your request" : "Needs a sales approver"}</span> : null}
                  </Td>
                </tr>
              );
            })}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/sales/approvals" />
      </Card>
    </>
  );
}

function BelowCostDetails({ p }: { p: BelowCost }) {
  if (!p?.lines) return null;
  return (
    <div className="mt-1 text-xs text-zinc-600">
      {p.customer} · invoice ৳ {formatNumber(p.grandTotal, 2)}
      <ul className="list-disc pl-4">
        {p.lines.map((l) => <li key={l.saleItemId}>{l.name}: {formatNumber(l.qty, 3)} at net ৳ {formatNumber(l.netUnit, 2)}, average cost ৳ {formatNumber(l.wac, 2)}, loss ৳ {formatNumber(l.lossPerUnit, 2)}/unit</li>)}
      </ul>
    </div>
  );
}

function CreditDetails({ p }: { p: Credit }) {
  if (!p?.exposure) return null;
  return <div className="mt-1 text-xs text-zinc-600">{p.customer} · limit ৳ {formatNumber(p.creditLimit, 2)} · balance ৳ {formatNumber(p.balance, 2)} · invoice ৳ {formatNumber(p.grandTotal, 2)} (paid at sale ৳ {formatNumber(p.paid, 2)}) → ৳ {formatNumber(p.exposure, 2)}</div>;
}
